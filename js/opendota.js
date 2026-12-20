// Клиент публичного API OpenDota + разбор ссылок Dotabuff/Steam.
(function () {
	'use strict';

	const D2O = (window.D2O = window.D2O || {});
	const API = 'https://api.opendota.com/api';
	const CACHE_PREFIX = 'd2o_player_v2_';
	const CACHE_TTL = 15 * 60 * 1000;
	const API_KEY_STORAGE = 'd2o_api_key';
	const memoryCache = new Map();
	const searchCache = new Map();
	const SEARCH_CACHE_TTL = 10 * 60 * 1000;

	function delay(ms) {
		return new Promise(function (resolve) {
			setTimeout(resolve, ms);
		});
	}

	function getApiKey() {
		try {
			return localStorage.getItem(API_KEY_STORAGE) || '';
		} catch (e) {
			return '';
		}
	}

	function setApiKey(key) {
		try {
			if (key) localStorage.setItem(API_KEY_STORAGE, key);
			else localStorage.removeItem(API_KEY_STORAGE);
			return true;
		} catch (e) {
			return false;
		}
	}

	function steam64ToAccount(steam64) {
		const base = 76561197960265728n;
		const id = BigInt(steam64) - base;
		if (id <= 0n || id > 0xffffffffn) return null;
		return Number(id);
	}

	function accountToSteam64(accountId) {
		try {
			const n = Number(accountId);
			if (!isFinite(n) || n <= 0) return '';
			return (BigInt(Math.trunc(n)) + 76561197960265728n).toString();
		} catch (e) {
			return '';
		}
	}

	function parsePlayerInput(raw) {
		const text = String(raw == null ? '' : raw).trim();
		if (!text) return { error: 'Пустая ссылка' };

		// Чистый числовой ID
		if (/^\d{5,12}$/.test(text)) {
			return { id: Number(text) };
		}

		// SteamID64
		if (/^\d{17}$/.test(text)) {
			const id = steam64ToAccount(text);
			return id ? { id: id } : { error: 'Некорректный SteamID64' };
		}

		// Ссылка Dotabuff / OpenDota / Stratz
		let m = text.match(/(?:dotabuff\.com|opendota\.com|stratz\.com)\/players\/(\d+)/i);
		if (m) return { id: Number(m[1]) };

		// Универсальный вариант: .../players/123456
		m = text.match(/\/players\/(\d{5,12})/i);
		if (m) return { id: Number(m[1]) };

		// Steam Community: profiles/7656...
		m = text.match(/steamcommunity\.com\/profiles\/(\d{17})/i);
		if (m) {
			const id = steam64ToAccount(m[1]);
			return id ? { id: id } : { error: 'Не удалось преобразовать SteamID64' };
		}

		if (/steamcommunity\.com\/id\//i.test(text)) {
			return {
				error: 'Vanity-ссылка Steam не подходит — откройте Dotabuff и скопируйте ссылку с числовым ID',
			};
		}

		return { error: 'Нужна ссылка Dotabuff (dotabuff.com/players/…), SteamID64 или числовой ID' };
	}

	function friendlyError(err) {
		if (!err) return 'неизвестная ошибка';
		if (err.code === 'RATE_LIMIT') return 'лимит запросов OpenDota';
		if (err.name === 'AbortError' || /abort/i.test(String(err.message))) return 'таймаут';
		return String(err.message || err);
	}

	function withApiKey(url) {
		const key = getApiKey();
		if (!key) return url;
		return url + (url.indexOf('?') === -1 ? '?' : '&') + 'api_key=' + encodeURIComponent(key);
	}

	async function fetchJSON(url, timeoutMs) {
		const ctrl = new AbortController();
		const timer = setTimeout(function () {
			ctrl.abort();
		}, timeoutMs || 18000);

		try {
			const res = await fetch(withApiKey(url), {
				signal: ctrl.signal,
				cache: 'no-store',
				headers: { Accept: 'application/json' },
			});

			if (res.status === 429) {
				const rateErr = new Error('Слишком много запросов');
				rateErr.code = 'RATE_LIMIT';
				throw rateErr;
			}
			if (!res.ok) {
				const httpErr = new Error('HTTP ' + res.status);
				httpErr.code = 'HTTP';
				httpErr.status = res.status;
				throw httpErr;
			}
			return await res.json();
		} finally {
			clearTimeout(timer);
		}
	}

	async function fetchRetry(url, timeoutMs, attempts) {
		let lastErr = null;
		for (let i = 0; i < attempts; i++) {
			try {
				return await fetchJSON(url, timeoutMs);
			} catch (err) {
				lastErr = err;
				if (err.code === 'RATE_LIMIT') throw err;
				if (i < attempts - 1) await delay(500 + i * 600);
			}
		}
		throw lastErr;
	}

	function normalizeSearchResults(raw) {
		const seen = new Set();
		const out = [];
		(Array.isArray(raw) ? raw : []).forEach(function (item) {
			if (!item) return;
			const id = Number(item.account_id);
			if (!id || id <= 0 || id >= 4294967294) return;
			if (seen.has(id)) return;
			seen.add(id);
			out.push({
				accountId: id,
				name: String(item.personaname || '').trim() || 'Игрок ' + id,
				avatar: item.avatarfull || '',
				lastMatchTime: item.last_match_time || '',
				similarity: Number(item.sml) || 0,
			});
		});
		return out;
	}

	async function searchPlayers(query) {
		const q = String(query == null ? '' : query)
			.trim()
			.slice(0, 64);
		if (q.length < 2) return [];

		const key = q.toLowerCase();
		const cached = searchCache.get(key);
		if (cached && Date.now() - cached.ts < SEARCH_CACHE_TTL) return cached.data;

		const raw = await fetchRetry(API + '/search?q=' + encodeURIComponent(q), 18000, 2);
		const data = normalizeSearchResults(raw).slice(0, 40);
		searchCache.set(key, { ts: Date.now(), data: data });
		return data;
	}

	function normalizePlayer(accountId, profileRes, heroesRes, matchesRes, fallbackName) {
		const profile = profileRes && profileRes.profile ? profileRes.profile : null;
		const heroesRaw = Array.isArray(heroesRes) ? heroesRes : [];
		const matchesRaw = Array.isArray(matchesRes) ? matchesRes : [];

		const heroes = heroesRaw
			.filter(function (h) {
				return h && h.hero_id && h.games > 0;
			})
			.map(function (h) {
				return {
					heroId: Number(h.hero_id),
					games: Number(h.games) || 0,
					win: Number(h.win) || 0,
					lastPlayed: Number(h.last_played) || 0,
				};
			});

		const matches = matchesRaw
			.filter(function (m) {
				return m && m.hero_id && m.start_time;
			})
			.map(function (m) {
				return {
					heroId: Number(m.hero_id),
					win: (Number(m.player_slot) < 128) === !!m.radiant_win,
					startTime: Number(m.start_time) || 0,
					gameMode: Number(m.game_mode) || 0,
					duration: Number(m.duration) || 0,
				};
			})
			.sort(function (a, b) {
				return a.startTime - b.startTime;
			});

		return {
			accountId: Number(accountId),
			name: (profile && (profile.personaname || profile.name)) || fallbackName || 'Игрок ' + accountId,
			avatar: (profile && profile.avatarfull) || '',
			rankTier: (profileRes && profileRes.rank_tier) || null,
			heroes: heroes,
			matches: matches,
		};
	}

	function readCache(accountId) {
		const now = Date.now();
		const mem = memoryCache.get(accountId);
		if (mem && now - mem.ts < CACHE_TTL) return mem.data;

		try {
			const raw = localStorage.getItem(CACHE_PREFIX + accountId);
			if (!raw) return null;
			const parsed = JSON.parse(raw);
			if (!parsed || !parsed.data || now - parsed.ts >= CACHE_TTL) return null;
			memoryCache.set(accountId, parsed);
			return parsed.data;
		} catch (e) {
			return null;
		}
	}

	function writeCache(accountId, data) {
		const entry = { ts: Date.now(), data: data };
		memoryCache.set(accountId, entry);
		try {
			localStorage.setItem(CACHE_PREFIX + accountId, JSON.stringify(entry));
		} catch (e) {
			// localStorage может быть переполнен или недоступен — не критично
		}
	}

	async function loadPlayer(accountId, opts) {
		opts = opts || {};
		const onStage = typeof opts.onStage === 'function' ? opts.onStage : function () {};

		if (!opts.noCache) {
			const cached = readCache(accountId);
			if (cached) {
				onStage('Из кэша');
				return cached;
			}
		}

		onStage('Профиль игрока');
		let profileRes = null;
		let profileErr = null;
		try {
			profileRes = await fetchRetry(API + '/players/' + accountId, 18000, 2);
		} catch (err) {
			profileErr = err;
		}

		onStage('Пул героев');
		let heroesRes = null;
		let heroesErr = null;
		try {
			heroesRes = await fetchRetry(API + '/players/' + accountId + '/heroes', 18000, 2);
		} catch (err) {
			heroesErr = err;
		}

		onStage('Последние матчи');
		let matchesRes = null;
		let matchesErr = null;
		try {
			const project = [
				'hero_id',
				'start_time',
				'radiant_win',
				'game_mode',
				'duration',
				'lobby_type',
			]
				.map(function (f) {
					return 'project=' + f;
				})
				.join('&');
			matchesRes = await fetchRetry(
				API + '/players/' + accountId + '/matches?limit=120&' + project,
				18000,
				2
			);
		} catch (err) {
			matchesErr = err;
		}

		const hasHeroes = Array.isArray(heroesRes) && heroesRes.length > 0;
		const hasMatches = Array.isArray(matchesRes) && matchesRes.length > 0;

		if (!hasHeroes && !hasMatches) {
			const reasons = [];
			if (profileErr) reasons.push('профиль: ' + friendlyError(profileErr));
			if (heroesErr) reasons.push('герои: ' + friendlyError(heroesErr));
			if (matchesErr) reasons.push('матчи: ' + friendlyError(matchesErr));
			if (heroesRes && !hasHeroes && matchesRes && !hasMatches) {
				reasons.push('нет публичных матчей (профиль закрыт или не найден)');
			}
			const err = new Error(
				'Не удалось получить данные' + (reasons.length ? ': ' + reasons.join('; ') : '')
			);
			err.code = 'NO_DATA';
			throw err;
		}

		const data = normalizePlayer(accountId, profileRes, heroesRes, matchesRes, 'Игрок ' + accountId);
		writeCache(accountId, data);
		return data;
	}

	function getDemoPlayers() {
		return (D2O.DEMO_PLAYERS || []).map(function (p) {
			const heroes = (p.heroes || []).map(function (h) {
				return { heroId: h[0], games: h[1], win: h[2], lastPlayed: h[3] };
			});
			const matches = (p.matches || []).map(function (m) {
				return {
					heroId: m[0],
					win: !!m[1],
					startTime: m[2],
					gameMode: m[3] || 0,
					duration: m[4] || 0,
				};
			});

			// «Сейчас» для демо-снимка фиксируем по последнему матчу, чтобы прогноз
			// не менялся со временем.
			let fixedNow = 0;
			matches.forEach(function (m) {
				if (m.startTime > fixedNow) fixedNow = m.startTime;
			});
			heroes.forEach(function (h) {
				if (h.lastPlayed > fixedNow) fixedNow = h.lastPlayed;
			});

			return {
				accountId: p.id,
				name: p.name,
				heroes: heroes,
				matches: matches,
				fixedNow: fixedNow + 1,
			};
		});
	}

	function loadDemoPlayer(accountId) {
		const found = getDemoPlayers().find(function (p) {
			return Number(p.accountId) === Number(accountId);
		});
		if (!found) return Promise.reject(new Error('Демо-профиль не найден'));
		found.avatar = '';
		found.rankTier = null;
		return Promise.resolve(found);
	}

	async function mapLimit(items, limit, worker) {
		const results = new Array(items.length);
		let next = 0;

		async function run() {
			while (true) {
				const index = next++;
				if (index >= items.length) return;
				results[index] = await worker(items[index], index);
			}
		}

		const runners = [];
		for (let i = 0; i < Math.min(limit, items.length); i++) runners.push(run());
		await Promise.all(runners);
		return results;
	}

	D2O.OpenDota = {
		parsePlayerInput: parsePlayerInput,
		searchPlayers: searchPlayers,
		accountToSteam64: accountToSteam64,
		loadPlayer: loadPlayer,
		getDemoPlayers: getDemoPlayers,
		loadDemoPlayer: loadDemoPlayer,
		getApiKey: getApiKey,
		setApiKey: setApiKey,
		mapLimit: mapLimit,
		friendlyError: friendlyError,
		clearMemoryCache: function () {
			memoryCache.clear();
		},
	};
})();
