// Признаки героев, обучение нейросети на истории игрока и сборка прогноза.
(function () {
	'use strict';

	const D2O = (window.D2O = window.D2O || {});

	const FEATURES = 12;
	const RECENT_WINDOW = 20;
	const MAX_MATCHES = 120;
	const NEG_PER_MATCH = 8;
	const DAY = 86400;
	const EPOCHS = 130;
	const HIDDEN = 14;

	function clamp(v, a, b) {
		return Math.max(a, Math.min(b, v));
	}

	function emptyStat() {
		return { games: 0, wins: 0, lastPlayed: 0 };
	}

	function plural(n, one, few, many) {
		const n10 = n % 10;
		const n100 = n % 100;
		if (n10 === 1 && n100 !== 11) return one;
		if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return few;
		return many;
	}

	// 12 признаков героя для конкретного игрока. Все значения в диапазоне ~0..1.
	function makeFeatures(hero, stat, recent, maxGames, refTime) {
		const f = new Float64Array(FEATURES);
		const games = stat ? stat.games : 0;
		const wins = stat ? stat.wins : 0;
		const last = stat ? stat.lastPlayed : 0;
		const rc = recent ? recent.count : 0;
		const rw = recent ? recent.wins : 0;
		const roles = hero.roles || [];

		f[0] = Math.log1p(games) / Math.log1p(Math.max(1, maxGames)); // доля в пуле (log)
		f[1] = (wins + 2) / (games + 4); // сглаженный винрейт
		f[2] = Math.min(1, rc / RECENT_WINDOW); // частота в последних 20 матчах
		f[3] = last > 0 ? Math.exp(-Math.max(0, refTime - last) / (DAY * 21)) : 0; // свежесть
		f[4] = (rw + 1) / (rc + 2); // винрейт в последних 20
		f[5] = hero.attr === 'str' ? 1 : 0;
		f[6] = hero.attr === 'agi' ? 1 : 0;
		f[7] = hero.attr === 'int' || hero.attr === 'all' ? 1 : 0;
		f[8] = roles.indexOf('Carry') !== -1 ? 1 : 0;
		f[9] = roles.indexOf('Support') !== -1 ? 1 : 0;
		f[10] = roles.indexOf('Initiator') !== -1 ? 1 : 0;
		f[11] = hero.attack === 'Ranged' ? 1 : 0;
		return f;
	}

	function sampleNegatives(picked, poolIds, allIds, count, rng) {
		const out = [];
		const used = new Set([picked]);
		const poolCount = Math.ceil(count / 2);

		for (let k = 0; k < count; k++) {
			const source = k < poolCount && poolIds.length > 0 ? poolIds : allIds;
			let pick = -1;

			for (let t = 0; t < 24; t++) {
				const cand = source[Math.floor(rng() * source.length)];
				if (!used.has(cand)) {
					pick = cand;
					break;
				}
			}

			if (pick === -1) {
				for (let t = 0; t < 200; t++) {
					const cand = allIds[Math.floor(rng() * allIds.length)];
					if (!used.has(cand)) {
						pick = cand;
						break;
					}
				}
			}

			if (pick !== -1) {
				used.add(pick);
				out.push(pick);
			}
		}
		return out;
	}

	// Обучающие примеры: для каждого матча — взятый герой (1) и случайные герои (0).
	// Признаки считаются только по матчам ДО текущего, чтобы не было утечки будущего.
	function buildTrainingSamples(matches, catalog, poolIds, rng) {
		const samples = [];
		const byId = D2O.Heroes.byId;
		const allIds = catalog.map(function (h) { return h.id; });
		const stats = new Map();
		const recentQueue = [];
		let maxGames = 1;

		for (let i = 0; i < matches.length; i++) {
			const m = matches[i];

			if (i >= 4 && byId.has(m.heroId)) {
				const recent = new Map();
				for (let q = 0; q < recentQueue.length; q++) {
					const r = recentQueue[q];
					let e = recent.get(r.heroId);
					if (!e) {
						e = { count: 0, wins: 0 };
						recent.set(r.heroId, e);
					}
					e.count++;
					if (r.win) e.wins++;
				}

				const picked = m.heroId;
				const refTime = m.startTime;
				const pStat = stats.get(picked) || emptyStat();
				const pRecent = recent.get(picked) || { count: 0, wins: 0 };

				samples.push({
					x: makeFeatures(byId.get(picked), pStat, pRecent, maxGames, refTime),
					y: 1,
				});

				const negIds = sampleNegatives(picked, poolIds, allIds, NEG_PER_MATCH, rng);
				for (let n = 0; n < negIds.length; n++) {
					const hero = byId.get(negIds[n]);
					const st = stats.get(negIds[n]) || emptyStat();
					const rc = recent.get(negIds[n]) || { count: 0, wins: 0 };
					samples.push({
						x: makeFeatures(hero, st, rc, maxGames, refTime),
						y: 0,
					});
				}
			}

			// Добавляем текущий матч в статистику для следующих шагов.
			let st = stats.get(m.heroId);
			if (!st) {
				st = emptyStat();
				stats.set(m.heroId, st);
			}
			st.games++;
			if (m.win) st.wins++;
			st.lastPlayed = m.startTime;
			if (st.games > maxGames) maxGames = st.games;

			recentQueue.push({ heroId: m.heroId, win: m.win });
			if (recentQueue.length > RECENT_WINDOW) recentQueue.shift();
		}

		return samples;
	}

	function predictFromStats(player, lifetime, matches, options) {
		options = options || {};
		const catalog = D2O.Heroes.list;
		const nowSec = Date.now() / 1000;
		const latestMatch = matches.length ? matches[matches.length - 1].startTime : 0;
		const refTime = player.fixedNow
			? Math.max(player.fixedNow, latestMatch + 1)
			: Math.max(nowSec, latestMatch + 1);

		// Недавние матчи
		const recent = new Map();
		const tail = matches.slice(-RECENT_WINDOW);
		for (let i = 0; i < tail.length; i++) {
			const m = tail[i];
			let e = recent.get(m.heroId);
			if (!e) {
				e = { count: 0, wins: 0 };
				recent.set(m.heroId, e);
			}
			e.count++;
			if (m.win) e.wins++;
		}

		// Пул героев для отрицательных примеров и масштабирования
		const poolSet = new Set();
		lifetime.forEach(function (_stat, heroId) {
			if (D2O.Heroes.byId.has(heroId)) poolSet.add(heroId);
		});
		for (let i = 0; i < matches.length; i++) {
			if (D2O.Heroes.byId.has(matches[i].heroId)) poolSet.add(matches[i].heroId);
		}
		const poolIds = Array.from(poolSet);

		// Обучение нейросети
		let usedMLP = false;
		let samples = [];
		let loss = 0;
		let mlp = null;
		const seed = Math.max(1, ((Number(player.accountId) || 7) * 2654435761 + poolIds.length * 97) >>> 0);

		if (matches.length >= 6) {
			const rng = D2O.mulberry32(seed);
			samples = buildTrainingSamples(matches, catalog, poolIds, rng);
			if (samples.length >= 16) {
				mlp = new D2O.MLP(FEATURES, HIDDEN, seed ^ 0x9e3779b9);
				loss = mlp.train(samples, {
					epochs: options.epochs || EPOCHS,
					lr: 0.06,
					momentum: 0.85,
					l2: 0.00005,
				});
				usedMLP = true;
			}
		}

		let maxGames = 1;
		lifetime.forEach(function (st) {
			if (st.games > maxGames) maxGames = st.games;
		});

		const raw = [];
		let recentWinSum = 0;
		let recentWinTotal = 0;
		recent.forEach(function (e) {
			recentWinSum += e.wins;
			recentWinTotal += e.count;
		});

		for (let i = 0; i < catalog.length; i++) {
			const hero = catalog[i];
			const stat = lifetime.get(hero.id) || emptyStat();
			const rec = recent.get(hero.id) || { count: 0, wins: 0 };
			const x = makeFeatures(hero, stat, rec, maxGames, refTime);

			const gamesShare = x[0];
			const winrate = x[1];
			const recShare = x[2];
			const recency = x[3];
			const recWinrate = x[4];

			const heur =
				0.40 * gamesShare +
				0.18 * recShare +
				0.16 * recency +
				0.16 * winrate +
				0.10 * recWinrate;

			const nn = usedMLP && mlp ? mlp.predict(x) : 0;
			let score = usedMLP ? 0.76 * nn + 0.24 * heur : heur;

			// Небольшой бонус за реальный опыт на герое, чтобы модель не уходила в чистую роль.
			if (stat.games > 0) {
				score += 0.015 * Math.min(1, Math.log1p(stat.games) / 4);
			}
			score = clamp(score, 1e-6, 1);

			raw.push({
				hero: hero,
				stat: stat,
				rec: rec,
				features: x,
				nn: nn,
				heur: heur,
				score: score,
				weight: 0,
				prob: 0,
			});
		}

		// Относительная оценка: приводим лучший герой игрока к 1 и заостряем распределение степенью gamma.
		// Так итоговые проценты не зависят от абсолютной калибровки выходов сети.
		const gamma = options.gamma || (usedMLP ? 4.2 : 5.5);
		let maxScore = 0;
		for (let i = 0; i < raw.length; i++) {
			if (raw[i].score > maxScore) maxScore = raw[i].score;
		}
		maxScore = maxScore || 1;

		let totalWeight = 0;
		for (let i = 0; i < raw.length; i++) {
			const normScore = Math.max(raw[i].score / maxScore, 1e-6);
			raw[i].weight = Math.pow(normScore, gamma);
			totalWeight += raw[i].weight;
		}
		for (let i = 0; i < raw.length; i++) {
			raw[i].prob = raw[i].weight / totalWeight;
		}

		const sorted = raw.slice().sort(function (a, b) {
			return b.prob - a.prob;
		});

		const top = sorted.slice(0, 10).map(function (r) {
			const st = r.stat;
			const rc = r.rec;
			const winrate = st.games > 0 ? st.wins / st.games : 0;
			const days = st.lastPlayed > 0 ? Math.floor((refTime - st.lastPlayed) / DAY) : null;
			const reasons = [];

			if (st.games > 0) {
				reasons.push(
					'В пуле: ' + st.games + ' ' + plural(st.games, 'матч', 'матча', 'матчей')
				);
			}
			if (rc.count > 0) {
				reasons.push(
					'За 20 матчей: ' + rc.count + ' ' + plural(rc.count, 'раз', 'раза', 'раз')
				);
			}
			if (st.games >= 5) {
				reasons.push('Винрейт ' + Math.round(winrate * 100) + '%');
			}
			if (days !== null && days <= 21) {
				reasons.push(days <= 0 ? 'Играл сегодня' : 'Играл ' + days + ' дн. назад');
			}
			if (!reasons.length) {
				reasons.push('Нет истории — оценка по роли');
			}

			return {
				heroId: r.hero.id,
				name: r.hero.ru,
				nameEn: r.hero.localized,
				icon: r.hero.icon,
				prob: r.prob,
				score: r.score,
				nn: r.nn,
				heur: r.heur,
				reasons: reasons.slice(0, 3),
				games: st.games,
				wins: st.wins,
				winrate: winrate,
				recentCount: rc.count,
				lastPlayed: st.lastPlayed,
			};
		});

		const top5Mass = sorted.slice(0, 5).reduce(function (sum, r) {
			return sum + r.prob;
		}, 0);

		let totalGames = 0;
		lifetime.forEach(function (st) {
			totalGames += st.games;
		});

		return {
			accountId: player.accountId,
			name: player.name,
			avatar: player.avatar || '',
			rankTier: player.rankTier || null,
			top: top,
			all: raw.map(function (r) {
				return { heroId: r.hero.id, prob: r.prob, score: r.score, nn: r.nn, heur: r.heur };
			}),
			top5Mass: top5Mass,
			summary: {
				matchesUsed: matches.length,
				poolSize: poolIds.length,
				totalGames: totalGames,
				recentWinrate: recentWinTotal ? recentWinSum / recentWinTotal : null,
				samples: samples.length,
				epochs: usedMLP ? options.epochs || EPOCHS : 0,
				loss: loss,
				usedMLP: usedMLP,
			},
		};
	}

	function predictPlayer(player, options) {
		if (!player) {
			throw new Error('Нет данных игрока');
		}

		// Последние матчи (фильтруем мусор и сортируем по времени)
		const matches = (player.matches || [])
			.filter(function (m) {
				return m && m.heroId && m.startTime && D2O.Heroes.byId.has(m.heroId);
			})
			.map(function (m) {
				return {
					heroId: m.heroId,
					win: !!m.win,
					startTime: m.startTime,
					gameMode: m.gameMode || 0,
					duration: m.duration || 0,
				};
			})
			.sort(function (a, b) {
				return a.startTime - b.startTime;
			})
			.slice(-MAX_MATCHES);

		// Пожизненная статистика по героям (или собираем из матчей, если её нет)
		const lifetime = new Map();
		const heroesSrc = player.heroes || [];
		for (let i = 0; i < heroesSrc.length; i++) {
			const h = heroesSrc[i];
			if (h && h.heroId && h.games > 0 && D2O.Heroes.byId.has(h.heroId)) {
				lifetime.set(h.heroId, {
					games: h.games,
					wins: h.win || 0,
					lastPlayed: h.lastPlayed || 0,
				});
			}
		}

		if (!lifetime.size && matches.length) {
			for (let i = 0; i < matches.length; i++) {
				const m = matches[i];
				let st = lifetime.get(m.heroId);
				if (!st) {
					st = emptyStat();
					lifetime.set(m.heroId, st);
				}
				st.games++;
				if (m.win) st.wins++;
				st.lastPlayed = Math.max(st.lastPlayed, m.startTime);
			}
		}

		if (!matches.length && !lifetime.size) {
			throw new Error('Нет публичных матчей: профиль закрыт или OpenDota ещё не видит игры');
		}

		return predictFromStats(player, lifetime, matches, options);
	}

	// Вероятность, что хотя бы один из врагов возьмёт героя: 1 - Π(1 - p_i).
	function aggregateTeam(predictions) {
		const map = new Map();

		for (let i = 0; i < predictions.length; i++) {
			const res = predictions[i];
			if (!res || !res.all) continue;

			for (let k = 0; k < res.all.length; k++) {
				const item = res.all[k];
				if (!item || !(item.prob > 0)) continue;

				let entry = map.get(item.heroId);
				if (!entry) {
					entry = { heroId: item.heroId, none: 1, contributors: [] };
					map.set(item.heroId, entry);
				}
				entry.none *= 1 - item.prob;
				entry.contributors.push({
					accountId: res.accountId,
					name: res.name,
					prob: item.prob,
				});
			}
		}

		const list = Array.from(map.values()).map(function (entry) {
			const contributors = entry.contributors
				.sort(function (a, b) {
					return b.prob - a.prob;
				})
				.filter(function (c) {
					return c.prob >= 0.012;
				})
				.slice(0, 3);

			return {
				heroId: entry.heroId,
				chance: 1 - entry.none,
				contributors: contributors,
			};
		});

		list.sort(function (a, b) {
			return b.chance - a.chance;
		});

		return list;
	}

	D2O.Predictor = {
		predictPlayer: predictPlayer,
		aggregateTeam: aggregateTeam,
		makeFeatures: makeFeatures,
		FEATURES: FEATURES,
		EPOCHS: EPOCHS,
		HIDDEN: HIDDEN,
	};
})();
