// Логика интерфейса Dota 2 Draft Oracle.
(function () {
	'use strict';

	const D2O = window.D2O;
	const MAX_PLAYERS = 5;
	const SEARCH_PAGE = 8;

	const state = {
		values: [''],
		analyzing: false,
		demo: false,
		toastTimer: null,
		searching: false,
		searchResults: [],
		searchQuery: '',
		searchShown: SEARCH_PAGE,
	};

	const els = {};

	function $(id) {
		return document.getElementById(id);
	}

	function esc(value) {
		return String(value == null ? '' : value)
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;')
			.replace(/'/g, '&#39;');
	}

	function safeUrl(url) {
		return /^https:\/\//i.test(String(url || '')) ? String(url) : '';
	}

	function initials(name) {
		const stop = { 'и': 1, 'оф': 1, 'зе': 1, 'в': 1, 'the': 1, 'of': 1, 'and': 1 };
		const parts = String(name || '?')
			.trim()
			.split(/\s+/)
			.filter(function (part) {
				return part && !stop[part.toLowerCase()];
			});
		if (!parts.length) return '?';
		if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
		return (parts[0].charAt(0) + parts[1].charAt(0)).toUpperCase();
	}

	function pct(prob) {
		const value = Number(prob) || 0;
		if (value > 0 && value < 0.005) return '<1%';
		if (value >= 0.995) return '>99%';
		return Math.round(value * 100) + '%';
	}

	function delay(ms) {
		return new Promise(function (resolve) {
			setTimeout(resolve, ms);
		});
	}

	function parseInput(text) {
		return D2O.OpenDota.parsePlayerInput(text);
	}

	function dotabuffUrl(accountId) {
		return 'https://www.dotabuff.com/players/' + accountId;
	}

	function opendotaUrl(accountId) {
		return 'https://www.opendota.com/players/' + accountId;
	}

	function steamUrl(accountId) {
		const steam64 = D2O.OpenDota.accountToSteam64
			? D2O.OpenDota.accountToSteam64(accountId)
			: '';
		return steam64 ? 'https://steamcommunity.com/profiles/' + steam64 : '';
	}

	function formatDate(iso) {
		if (!iso) return '';
		const d = new Date(iso);
		if (isNaN(d.getTime())) return '';
		try {
			return d.toLocaleDateString('ru-RU', {
				day: '2-digit',
				month: '2-digit',
				year: 'numeric',
			});
		} catch (e) {
			return '';
		}
	}

	function heroIconHtml(heroId, cls) {
		const hero = D2O.Heroes.get(heroId);
		const name = hero ? hero.ru : 'Герой #' + heroId;
		const icon = safeUrl(hero ? hero.icon : '');
		const fallback = esc(initials(name));
		return (
			'<span class="hero-icon ' +
			(cls || '') +
			'">' +
			'<span class="hero-fallback">' +
			fallback +
			'</span>' +
			(icon
				? '<img src="' +
					esc(icon) +
					'" alt="' +
					esc(name) +
					'" loading="lazy" onerror="this.classList.add(\'is-broken\')">'
				: '') +
			'</span>'
		);
	}

	function rankLabel(tier) {
		if (!tier) return '';
		const t = Number(tier);
		const idx = Math.floor(t / 10);
		const lvl = t % 10;
		const names = [
			'',
			'Герольд',
			'Страж',
			'Крестоносец',
			'Архонт',
			'Легенда',
			'Древний',
			'Божество',
			'Бессмертный',
		];
		if (idx >= 8) {
			if (t > 80) return 'Бессмертный #' + (t - 80);
			return 'Бессмертный';
		}
		const base = names[idx];
		if (!base) return '';
		return base + (lvl >= 1 && lvl <= 5 ? ' ' + lvl : '');
	}

	/* ----------------------------------------------------------------------
	   Поля ввода
	   ---------------------------------------------------------------------- */

	function updateLimitUI() {
		const filled = state.values.filter(function (v) {
			return v.trim();
		}).length;
		els.limitNote.textContent = filled + ' / ' + MAX_PLAYERS;
		const busy = state.analyzing;
		els.addPlayerBtn.disabled = busy || state.values.length >= MAX_PLAYERS;
		els.demoBtn.disabled = busy;
		els.analyzeBtn.disabled = busy;
		els.analyzeBtn.setAttribute('aria-busy', busy ? 'true' : 'false');
		updateSearchControls();
		syncSearchButtons();
	}

	function rowHint(value) {
		if (!value || !value.trim()) {
			return { cls: '', text: 'Ссылка на Dotabuff, SteamID64 или числовой ID' };
		}
		const parsed = parseInput(value);
		if (parsed.id) {
			return {
				cls: 'ok',
				text: 'Dotabuff найден: dotabuff.com/players/' + parsed.id,
				valid: true,
			};
		}
		return { cls: 'err', text: parsed.error || 'Некорректная ссылка', invalid: true };
	}

	function updateRowValidation(row, value) {
		row.classList.remove('is-valid', 'is-invalid');
		const hint = row.querySelector('.row-hint');
		const info = rowHint(value);
		if (hint) {
			hint.className = 'row-hint' + (info.cls ? ' ' + info.cls : '');
			hint.textContent = info.text;
		}
		if (info.valid) row.classList.add('is-valid');
		if (info.invalid) row.classList.add('is-invalid');
	}

	function renderRows(focusIndex) {
		if (!state.values.length) state.values = [''];
		state.values = state.values.slice(0, MAX_PLAYERS);

		els.playersList.innerHTML = state.values
			.map(function (value, i) {
				const info = rowHint(value);
				const inputDisabled = state.analyzing ? ' disabled' : '';
				const removeDisabled = state.analyzing || state.values.length === 1 ? ' disabled' : '';
				return (
					'<div class="player-row' +
					(info.valid ? ' is-valid' : '') +
					(info.invalid ? ' is-invalid' : '') +
					'" data-index="' +
					i +
					'">' +
					'<div class="slot-num">' +
					(i + 1) +
					'</div>' +
					'<div class="row-main">' +
					'<div class="input-shell">' +
					'<svg class="input-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
					'<path d="M10 13a5 5 0 0 0 7.1.1l3-3a5 5 0 0 0-7.1-7.1L11 5"/>' +
					'<path d="M14 11a5 5 0 0 0-7.1-.1l-3 3A5 5 0 0 0 11 21l2-2"/>' +
					'</svg>' +
					'<input type="text" value="' +
					esc(value) +
					'" placeholder="https://www.dotabuff.com/players/70388657" autocomplete="off" spellcheck="false" aria-label="Профиль врага ' +
					(i + 1) +
					'"' +
					inputDisabled +
					'>' +
					'</div>' +
					'<div class="row-hint' +
					(info.cls ? ' ' + info.cls : '') +
					'">' +
					esc(info.text) +
					'</div>' +
					'</div>' +
					'<button type="button" class="icon-btn remove-btn" title="Удалить" aria-label="Удалить профиль ' +
					(i + 1) +
					'"' +
					removeDisabled +
					'>×</button>' +
					'</div>'
				);
			})
			.join('');

		attachRowEvents();
		updateLimitUI();

		if (typeof focusIndex === 'number') {
			const inputs = els.playersList.querySelectorAll('input');
			const target = inputs[focusIndex];
			if (target) {
				target.focus();
				target.setSelectionRange(target.value.length, target.value.length);
			}
		}
	}

	function attachRowEvents() {
		const rows = els.playersList.querySelectorAll('.player-row');
		rows.forEach(function (row) {
			const index = Number(row.getAttribute('data-index'));
			const input = row.querySelector('input');
			const remove = row.querySelector('.remove-btn');
			if (!input) return;

			input.addEventListener('input', function () {
				state.values[index] = input.value;
				updateRowValidation(row, input.value);
				updateLimitUI();
				clearFormError();
			});

			input.addEventListener('keydown', function (e) {
				if (e.key === 'Enter') {
					e.preventDefault();
					runAnalysis();
				}
			});

			input.addEventListener('paste', function (e) {
				const clip = e.clipboardData || window.clipboardData;
				if (!clip) return;
				const text = clip.getData('text') || '';
				const parts = text
					.split(/[\s,;]+/)
					.map(function (s) {
						return s.trim();
					})
					.filter(Boolean);
				if (parts.length < 2) return;
				const validCount = parts.filter(function (p) {
					return parseInput(p).id;
				}).length;
				if (!validCount) return;

				e.preventDefault();
				const before = state.values.slice(0, index);
				const after = state.values.slice(index + 1);
				const merged = before.concat(parts, after);
				const truncated = merged.length > MAX_PLAYERS;
				state.values = merged.slice(0, MAX_PLAYERS);
				if (!state.values.length) state.values = [''];
				renderRows(Math.min(index + parts.length - 1, state.values.length - 1));
				if (truncated) {
					showToast('Можно анализировать не более ' + MAX_PLAYERS + ' игроков');
				}
			});

			if (remove) {
				remove.addEventListener('click', function () {
					if (state.analyzing || state.values.length <= 1) return;
					state.values.splice(index, 1);
					renderRows();
				});
			}
		});
	}

	function collectEntries() {
		const entries = [];
		const errors = [];
		const seen = new Set();
		let duplicates = 0;

		state.values.forEach(function (value, i) {
			const text = value.trim();
			if (!text) return;
			const parsed = parseInput(text);
			if (parsed.error) {
				errors.push({ i: i, msg: parsed.error });
				return;
			}
			if (seen.has(parsed.id)) {
				duplicates++;
				return;
			}
			seen.add(parsed.id);
			entries.push({ id: parsed.id, raw: text, display: 'ID ' + parsed.id });
		});

		if (errors.length) {
			return {
				entries: [],
				error:
					'Исправьте ошибки в полях: ' +
					errors
						.map(function (e) {
							return '№' + (e.i + 1) + ' — ' + e.msg;
						})
						.join('; '),
			};
		}

		if (!entries.length) {
			return {
				entries: [],
				error: duplicates
					? 'Все профили повторяются — добавьте разные ссылки.'
					: 'Добавьте хотя бы один профиль врага.',
			};
		}

		return { entries: entries, duplicates: duplicates };
	}

	/* ----------------------------------------------------------------------
	   Сообщения
	   ---------------------------------------------------------------------- */

	function showFormError(message) {
		els.formError.textContent = message;
		els.formError.classList.remove('hidden');
	}

	function clearFormError() {
		els.formError.classList.add('hidden');
		els.formError.textContent = '';
	}

	function showToast(message) {
		clearTimeout(state.toastTimer);
		els.toast.classList.add('hidden');
		// Перезапуск анимации
		void els.toast.offsetWidth;
		els.toast.textContent = message;
		els.toast.classList.remove('hidden');
		state.toastTimer = setTimeout(function () {
			els.toast.classList.add('hidden');
		}, 3400);
	}

	/* ----------------------------------------------------------------------
	   Поиск игроков в Dota 2 и автоопределение Dotabuff
	   ---------------------------------------------------------------------- */

	function filledCount() {
		return state.values.filter(function (v) {
			return v.trim();
		}).length;
	}

	function isEnemyAdded(accountId) {
		const id = Number(accountId);
		for (let i = 0; i < state.values.length; i++) {
			const parsed = parseInput(state.values[i]);
			if (parsed.id === id) return true;
		}
		return false;
	}

	function setSearchStatus(text, kind) {
		if (!els.searchStatus) return;
		if (!text) {
			els.searchStatus.textContent = '';
			els.searchStatus.className = 'search-status hidden';
			return;
		}
		els.searchStatus.textContent = text;
		els.searchStatus.className = 'search-status is-' + (kind || 'info');
	}

	function updateSearchControls() {
		const busy = state.analyzing || state.searching;
		if (els.nickInput) els.nickInput.disabled = state.analyzing;
		if (els.nickSearchBtn) {
			els.nickSearchBtn.disabled = state.analyzing;
			els.nickSearchBtn.setAttribute('aria-busy', state.searching ? 'true' : 'false');
		}
		if (els.nickSearchLabel) {
			els.nickSearchLabel.textContent = state.searching ? 'Ищем в Dota 2…' : 'Найти в Dota 2';
		}
		if (els.nickSearchSpinner) els.nickSearchSpinner.classList.toggle('hidden', !state.searching);
		if (els.nickSearchIcon) els.nickSearchIcon.classList.toggle('hidden', state.searching);
		if (els.nickChips) {
			els.nickChips.querySelectorAll('.nick-chip').forEach(function (chip) {
				chip.disabled = busy;
			});
		}
	}

	function syncSearchButtons() {
		if (!els.searchResults) return;
		const full = filledCount() >= MAX_PLAYERS;
		els.searchResults.querySelectorAll('.found-add').forEach(function (btn) {
			const id = Number(btn.getAttribute('data-id'));
			const added = isEnemyAdded(id);
			btn.disabled = added || full || state.analyzing || state.searching;
			btn.classList.toggle('is-added', added);
			btn.textContent = added ? '✓ В списке' : '+ Враги';
			if (!added && full) btn.title = 'В списке уже 5 врагов';
			else btn.removeAttribute('title');
		});
	}

	function clearSearchResults() {
		state.searchResults = [];
		state.searchQuery = '';
		state.searchShown = SEARCH_PAGE;
		if (els.searchResults) {
			els.searchResults.classList.add('hidden');
			els.searchResults.innerHTML = '';
		}
	}

	function renderSearchResults() {
		const results = state.searchResults;
		if (!results.length) {
			clearSearchResults();
			return;
		}

		const shown = Math.min(results.length, state.searchShown);
		const cards = results
			.slice(0, shown)
			.map(function (c) {
				const last = formatDate(c.lastMatchTime);
				const steam = steamUrl(c.accountId);
				const dbUrl = dotabuffUrl(c.accountId);
				return (
					'<div class="found-card">' +
					avatarHtml(c.name, c.avatar) +
					'<div class="found-main">' +
					'<div class="found-top">' +
					'<span class="found-name">' +
					esc(c.name) +
					'</span>' +
					'<span class="found-id">ID ' +
					esc(String(c.accountId)) +
					'</span>' +
					'</div>' +
					'<div class="found-meta">' +
					(last ? 'Последний матч в Dota 2: ' + esc(last) : 'Нет данных о последнем матче') +
					'</div>' +
					'<div class="found-links">' +
					'<a class="found-link found-link-db" href="' +
					esc(dbUrl) +
					'" target="_blank" rel="noopener noreferrer" title="Открыть профиль на Dotabuff">' +
					'<span class="db-mark">DB</span> Dotabuff найден: dotabuff.com/players/' +
					esc(String(c.accountId)) +
					' ↗</a>' +
					(steam
						? '<a class="found-link" href="' +
							esc(steam) +
							'" target="_blank" rel="noopener noreferrer">Steam ↗</a>'
						: '') +
					'<a class="found-link" href="' +
					esc(opendotaUrl(c.accountId)) +
					'" target="_blank" rel="noopener noreferrer">OpenDota ↗</a>' +
					'</div>' +
					'</div>' +
					'<button type="button" class="btn found-add" data-id="' +
					esc(String(c.accountId)) +
					'" data-name="' +
					esc(c.name) +
					'">+ Враги</button>' +
					'</div>'
				);
			})
			.join('');

		const moreLeft = results.length - shown;
		const moreBtn =
			moreLeft > 0
				? '<button type="button" class="btn btn-ghost btn-small found-more">Показать ещё · осталось ' +
					moreLeft +
					'</button>'
				: '';

		els.searchResults.innerHTML =
			'<div class="search-results-head">' +
			'<span>Найдено в Dota 2: <b>' +
			results.length +
			'</b> · показано ' +
			shown +
			'</span>' +
			'<span>Нажмите «+ Враги» — Dotabuff добавится в список</span>' +
			'</div>' +
			cards +
			moreBtn;
		els.searchResults.classList.remove('hidden');
		syncSearchButtons();
	}

	function addEnemyById(accountId, opts) {
		opts = opts || {};
		const id = Number(accountId);
		if (!id) return false;

		if (isEnemyAdded(id)) {
			showToast('Этот игрок уже в списке врагов');
			syncSearchButtons();
			return false;
		}

		let slot = -1;
		for (let i = 0; i < state.values.length; i++) {
			if (!state.values[i].trim()) {
				slot = i;
				break;
			}
		}
		if (slot === -1) {
			if (state.values.length >= MAX_PLAYERS) {
				showToast('В списке уже 5 врагов — удалите одного, чтобы добавить нового');
				return false;
			}
			state.values.push('');
			slot = state.values.length - 1;
		}

		state.values[slot] = dotabuffUrl(id);
		clearFormError();
		renderRows();
		if (opts.toast !== false) {
			const label = opts.name ? '«' + opts.name + '»' : 'ID ' + id;
			showToast('Враг добавлен: ' + label + ' · Dotabuff найден');
		}
		return true;
	}

	async function searchByNick(explicitQuery) {
		if (state.searching || state.analyzing) return;

		const text = String(explicitQuery != null ? explicitQuery : els.nickInput.value || '').trim();
		if (explicitQuery != null) els.nickInput.value = text;

		if (!text) {
			setSearchStatus('Введите ник игрока в Dota 2 — или вставьте ссылку Dotabuff вручную.', 'error');
			els.nickInput.focus();
			return;
		}

		// Если в поле поиска вставили ссылку или ID — сразу добавляем врага.
		const parsed = parseInput(text);
		if (parsed.id) {
			if (addEnemyById(parsed.id, { toast: false })) {
				els.nickInput.value = '';
				setSearchStatus(
					'Профиль добавлен в список врагов. Dotabuff найден: ' + dotabuffUrl(parsed.id),
					'ok'
				);
			}
			return;
		}
		if (/^https?:\/\//i.test(text) || /steamcommunity\.com/i.test(text) || /dotabuff\.com/i.test(text)) {
			setSearchStatus(parsed.error || 'Не удалось распознать ссылку', 'error');
			return;
		}
		if (text.length < 2) {
			setSearchStatus('Введите хотя бы 2 символа ника.', 'error');
			return;
		}

		state.searching = true;
		state.searchResults = [];
		state.searchQuery = '';
		state.searchShown = SEARCH_PAGE;
		els.searchResults.classList.add('hidden');
		els.searchResults.innerHTML = '';
		clearFormError();
		setSearchStatus(
			'Ищем «' +
				text +
				'» в базе игроков Dota 2 и определяем профиль Dotabuff… Первый запрос может занять до 30 секунд.',
			'loading'
		);
		updateSearchControls();

		try {
			const results = await D2O.OpenDota.searchPlayers(text);
			if (!results.length) {
				setSearchStatus(
					'В базе Dota 2 никого не найдено по запросу «' +
						text +
						'». Проверьте написание ника или вставьте ссылку Dotabuff вручную.',
					'error'
				);
			} else {
				state.searchResults = results;
				state.searchQuery = text;
				state.searchShown = SEARCH_PAGE;
				renderSearchResults();
				setSearchStatus(
					'Поиск завершён. Dotabuff определён автоматически — добавляйте игроков в список врагов.',
					'ok'
				);
			}
		} catch (err) {
			setSearchStatus(
				'Не удалось выполнить поиск в Dota 2: ' +
					D2O.OpenDota.friendlyError(err) +
					'. Попробуйте ещё раз или вставьте ссылку Dotabuff вручную.',
				'error'
			);
		} finally {
			state.searching = false;
			updateSearchControls();
			syncSearchButtons();
		}
	}

	/* ----------------------------------------------------------------------
	   Прогресс
	   ---------------------------------------------------------------------- */

	function renderProgressRows(entries) {
		els.progressRows.innerHTML = entries
			.map(function (entry, i) {
				return (
					'<div class="progress-row is-pending" data-progress-index="' +
					i +
					'">' +
					'<span class="progress-icon">' +
					(i + 1) +
					'</span>' +
					'<div class="progress-info">' +
					'<span class="progress-name">' +
					esc(entry.display) +
					'</span>' +
					'<span class="progress-status">В очереди</span>' +
					'</div>' +
					'</div>'
				);
			})
			.join('');
	}

	function setProgress(index, name, statusText, mode) {
		const row = els.progressRows.querySelector('[data-progress-index="' + index + '"]');
		if (!row) return;
		if (name) {
			const nameEl = row.querySelector('.progress-name');
			if (nameEl) nameEl.textContent = name;
		}
		const statusEl = row.querySelector('.progress-status');
		if (statusEl) statusEl.textContent = statusText;

		row.classList.remove('is-pending', 'is-loading', 'is-done', 'is-error');
		row.classList.add('is-' + mode);

		const icon = row.querySelector('.progress-icon');
		if (!icon) return;
		if (mode === 'loading') {
			icon.innerHTML = '<span class="spinner"></span>';
		} else if (mode === 'done') {
			icon.innerHTML =
				'<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5 9-10"/></svg>';
		} else if (mode === 'error') {
			icon.textContent = '!';
		} else {
			icon.textContent = String(index + 1);
		}
	}

	function setAnalyzingUI(on) {
		els.analyzeBtn.disabled = on;
		els.demoBtn.disabled = on;
		els.analyzeBtnLabel.textContent = on ? 'Анализируем…' : 'Анализировать драфт';
		els.analyzeBtn.setAttribute('aria-busy', on ? 'true' : 'false');
		els.playersList.querySelectorAll('input').forEach(function (input) {
			input.disabled = on;
		});
		els.playersList.querySelectorAll('.remove-btn').forEach(function (btn) {
			btn.disabled = on || state.values.length === 1;
		});
		updateLimitUI();
	}

	/* ----------------------------------------------------------------------
	   Запуск анализа
	   ---------------------------------------------------------------------- */

	async function runAnalysis(opts) {
		opts = opts || {};
		if (state.analyzing) return;

		const collected = collectEntries();
		if (!collected.entries.length) {
			showFormError(collected.error || 'Добавьте хотя бы один профиль врага.');
			return;
		}

		clearFormError();
		if (collected.duplicates) {
			showToast('Повторяющиеся профили учтены один раз');
		}

		const entries = collected.entries;
		state.analyzing = true;
		state.demo = !!opts.demo;
		setAnalyzingUI(true);

		els.results.classList.add('hidden');
		els.progressPanel.classList.remove('hidden');
		renderProgressRows(entries);
		els.progressTitle.textContent = opts.demo
			? 'Загружаем демо-профили и обучаем нейросеть…'
			: 'Загружаем данные и обучаем нейросеть…';

		setTimeout(function () {
			if (state.analyzing) {
				els.progressPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
			}
		}, 80);

		const started = performance.now();
		const outcomes = new Array(entries.length);

		await D2O.OpenDota.mapLimit(entries, 2, async function (entry, index) {
			try {
				setProgress(index, null, 'Загрузка профиля…', 'loading');
				let player;
				if (opts.demo) {
					player = await D2O.OpenDota.loadDemoPlayer(entry.id);
					await delay(140 + index * 70);
				} else {
					player = await D2O.OpenDota.loadPlayer(entry.id, {
						noCache: !!opts.noCache,
						onStage: function (stage) {
							setProgress(index, null, stage + '…', 'loading');
						},
					});
				}
				entry.display = player.name;
				setProgress(index, player.name + ' · ID ' + entry.id, 'Данные получены', 'loading');

				setProgress(index, null, 'Обучение нейросети…', 'loading');
				await delay(25);

				const pred = D2O.Predictor.predictPlayer(player);
				outcomes[index] = { ok: true, entry: entry, player: player, pred: pred };
				setProgress(index, null, 'Готово', 'done');
			} catch (err) {
				const message = D2O.OpenDota.friendlyError(err);
				outcomes[index] = { ok: false, entry: entry, error: message };
				setProgress(index, null, 'Ошибка: ' + message, 'error');
			}
		});

		const elapsed = Math.round(performance.now() - started);
		renderResults(outcomes, { demo: !!opts.demo, elapsed: elapsed });

		state.analyzing = false;
		setAnalyzingUI(false);
		els.progressPanel.classList.add('hidden');
		els.results.classList.remove('hidden');

		requestAnimationFrame(function () {
			els.results.scrollIntoView({ behavior: 'smooth', block: 'start' });
		});
	}

	/* ----------------------------------------------------------------------
	   Рендер результатов
	   ---------------------------------------------------------------------- */

	function avatarHtml(name, avatar) {
		const url = safeUrl(avatar);
		return (
			'<span class="avatar">' +
			'<span class="avatar-fallback">' +
			esc(initials(name)) +
			'</span>' +
			(url
				? '<img src="' +
					esc(url) +
					'" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.classList.add(\'is-broken\')">'
				: '') +
			'</span>'
		);
	}

	function renderSummary(outcomes, ok, bad) {
		let totalMatches = 0;
		let focusSum = 0;
		const poolSet = new Set();

		ok.forEach(function (o) {
			totalMatches += o.pred.summary.matchesUsed;
			focusSum += o.pred.top5Mass;
			const heroes = o.player.heroes || [];
			let fromHeroes = false;
			heroes.forEach(function (h) {
				if (h.games > 0 && D2O.Heroes.byId.has(h.heroId)) {
					poolSet.add(h.heroId);
					fromHeroes = true;
				}
			});
			if (!fromHeroes) {
				(o.player.matches || []).forEach(function (m) {
					if (D2O.Heroes.byId.has(m.heroId)) poolSet.add(m.heroId);
				});
			}
		});

		const avgFocus = ok.length ? focusSum / ok.length : 0;
		const cards = [
			{
				value: ok.length + (bad.length ? ' / ' + outcomes.length : ''),
				label: 'Игроков проанализировано',
				sub: bad.length ? bad.length + ' с ошибкой' : 'все профили загружены',
			},
			{
				value: totalMatches,
				label: 'Матчей в обучении',
				sub: 'последние матчи каждого игрока',
			},
			{
				value: poolSet.size,
				label: 'Уникальных героев в пуле',
				sub: 'встречались в истории врагов',
			},
			{
				value: pct(avgFocus),
				label: 'Средний фокус топ-5',
				sub: 'доля вероятности на 5 героев',
			},
		];

		els.summary.innerHTML = cards
			.map(function (c, i) {
				return (
					'<div class="summary-card reveal" style="--i:' +
					i +
					'">' +
					'<div class="summary-value">' +
					esc(String(c.value)) +
					'</div>' +
					'<div class="summary-label">' +
					esc(c.label) +
					'</div>' +
					'<div class="summary-sub">' +
					esc(c.sub) +
					'</div>' +
					'</div>'
				);
			})
			.join('');
	}

	function renderTeamPanel(team, playersCount) {
		if (!team.length) {
			els.teamPanel.classList.add('hidden');
			els.teamPanel.innerHTML = '';
			return;
		}
		els.teamPanel.classList.remove('hidden');

		const threats = team.slice(0, 12);
		const bans = team.slice(0, 6);

		const threatRows = threats
			.map(function (t, i) {
				const hero = D2O.Heroes.get(t.heroId);
				const name = hero ? hero.ru : 'Герой #' + t.heroId;
				const width = Math.max(3, Math.min(100, t.chance * 100)).toFixed(1);
				const chips = (t.contributors || [])
					.map(function (c) {
						return (
							'<span class="chip"><b>' +
							esc(c.name) +
							'</b> ' +
							pct(c.prob) +
							'</span>'
						);
					})
					.join('');
				return (
					'<div class="threat-row">' +
					'<span class="threat-rank">' +
					(i + 1) +
					'</span>' +
					heroIconHtml(t.heroId, 'threat-icon') +
					'<div class="threat-main">' +
					'<div class="threat-top">' +
					'<span class="threat-name">' +
					esc(name) +
					'</span>' +
					'<span class="threat-pct">' +
					pct(t.chance) +
					'</span>' +
					'</div>' +
					'<div class="threat-bar"><i style="--w:' +
					width +
					'%"></i></div>' +
					(chips ? '<div class="threat-chips">' + chips + '</div>' : '') +
					'</div>' +
					'</div>'
				);
			})
			.join('');

		const banRows = bans
			.map(function (b, i) {
				const hero = D2O.Heroes.get(b.heroId);
				const name = hero ? hero.ru : 'Герой #' + b.heroId;
				return (
					'<div class="ban-item">' +
					'<span class="ban-rank">' +
					(i + 1) +
					'</span>' +
					heroIconHtml(b.heroId, 'ban-hero') +
					'<span class="ban-name">' +
					esc(name) +
					'</span>' +
					'<span class="ban-pct">' +
					pct(b.chance) +
					'</span>' +
					'</div>'
				);
			})
			.join('');

		els.teamPanel.innerHTML =
			'<div class="team-grid">' +
			'<div class="team-threats">' +
			'<div class="team-col-head"><h3>Кого опасаться всей командой</h3></div>' +
			'<p class="team-desc">Вероятность, что хотя бы один из ' +
			playersCount +
			' врагов возьмёт героя в следующем матче. Прогнозы игроков считаются независимыми.</p>' +
			'<div class="threat-list">' +
			threatRows +
			'</div>' +
			'</div>' +
			'<aside class="team-bans">' +
			'<div class="team-col-head"><h3>Кандидаты на бан</h3></div>' +
			'<p class="team-desc">Сначала баньте то, что враги берут чаще всего.</p>' +
			'<div class="ban-list">' +
			banRows +
			'</div>' +
			'<div class="team-note">Шанс — вероятность появления героя хотя бы у одного врага, а не гарантия пика. Модель не знает о текущем драфте и банах соперника.</div>' +
			'</aside>' +
			'</div>';
	}

	function renderPlayerCard(outcome, index) {
		const pred = outcome.pred;
		const summary = pred.summary;
		const picks = pred.top.slice(0, 5);

		const pickRows = picks
			.map(function (p) {
				const width = (Math.max(2, Math.min(100, p.prob * 100))).toFixed(1);
				const reasons = p.reasons
					.map(function (r) {
						return esc(r);
					})
					.join(' · ');
				return (
					'<div class="pick-row">' +
					heroIconHtml(p.heroId, 'pick-icon') +
					'<div class="pick-main">' +
					'<div class="pick-top">' +
					'<div class="pick-name">' +
					esc(p.name) +
					'<span class="pick-name-en">' +
					esc(p.nameEn) +
					'</span>' +
					'</div>' +
					'<div class="pick-pct">' +
					pct(p.prob) +
					'</div>' +
					'</div>' +
					'<div class="pick-bar"><i style="--w:' +
					width +
					'%"></i></div>' +
					'<div class="pick-reasons">' +
					reasons +
					'</div>' +
					'</div>' +
					'</div>'
				);
			})
			.join('');

		const rank = rankLabel(pred.rankTier);
		const metaParts = ['ID ' + pred.accountId];
		if (rank) metaParts.push(rank);
		metaParts.push('Пул: ' + summary.poolSize + ' гер.');
		if (summary.matchesUsed) metaParts.push(summary.matchesUsed + ' матчей');

		let lastMatch = 0;
		(outcome.player.matches || []).forEach(function (m) {
			if (m.startTime > lastMatch) lastMatch = m.startTime;
		});
		if (lastMatch) {
			try {
				metaParts.push(
					'посл. матч ' +
						new Date(lastMatch * 1000).toLocaleDateString('ru-RU', {
							day: '2-digit',
							month: '2-digit',
							year: '2-digit',
						})
				);
			} catch (e) {
				// не критично
			}
		}

		const modelInfo = summary.usedMLP
			? 'MLP 12→14→1 обучена'
			: 'мало матчей — работает эвристика';

		const detailItems = [
			['Матчей', summary.matchesUsed],
			['Примеров', summary.samples],
			['Эпох', summary.epochs || '—'],
			['Loss', summary.loss ? summary.loss.toFixed(3) : '—'],
			[
				'Винрейт за 20',
				summary.recentWinrate != null ? Math.round(summary.recentWinrate * 100) + '%' : '—',
			],
			['Модель', modelInfo],
		];

		const detailsHtml = detailItems
			.map(function (d) {
				return (
					'<span>' +
					esc(d[0]) +
					': <b>' +
					esc(String(d[1])) +
					'</b></span>'
				);
			})
			.join('');

		return (
			'<article class="player-card reveal" style="--i:' +
			index +
			'">' +
			'<div class="player-head">' +
			avatarHtml(pred.name, pred.avatar) +
			'<div class="player-title">' +
			'<h3 class="player-name">' +
			esc(pred.name) +
			'</h3>' +
			'<div class="player-meta">' +
			esc(metaParts.join(' · ')) +
			'</div>' +
			'</div>' +
			'<div class="focus-badge" title="Суммарная вероятность топ-5 героев">' +
			'<b>' +
			pct(pred.top5Mass) +
			'</b>' +
			'<span>топ-5</span>' +
			'</div>' +
			'</div>' +
			'<div class="pick-list">' +
			pickRows +
			'</div>' +
			'<details class="model-details">' +
			'<summary>Параметры модели · ' +
			esc(modelInfo) +
			'</summary>' +
			'<div class="model-grid">' +
			detailsHtml +
			'</div>' +
			'</details>' +
			'</article>'
		);
	}

	function renderErrorCard(outcome, index) {
		const entry = outcome.entry;
		return (
			'<article class="player-card error-card reveal" style="--i:' +
			index +
			'">' +
			'<div class="player-head">' +
			'<span class="avatar"><span class="avatar-fallback">!</span></span>' +
			'<div class="player-title">' +
			'<h3 class="player-name">' +
			esc(entry.display || 'ID ' + entry.id) +
			'</h3>' +
			'<div class="player-meta">ID ' +
			esc(String(entry.id)) +
			'</div>' +
			'</div>' +
			'</div>' +
			'<div class="error-text">' +
			esc(outcome.error) +
			'</div>' +
			'<div class="error-tip">Проверьте, что профиль Dotabuff открыт, ID существует и OpenDota отвечает. Нажмите «Обновить», чтобы повторить запрос.</div>' +
			'</article>'
		);
	}

	function renderResults(outcomes, meta) {
		const ok = outcomes.filter(function (o) {
			return o.ok;
		});
		const bad = outcomes.filter(function (o) {
			return !o.ok;
		});

		els.demoBadge.classList.toggle('hidden', !meta.demo);

		const timeStr = new Date().toLocaleTimeString('ru-RU', {
			hour: '2-digit',
			minute: '2-digit',
		});
		els.resultsSubtitle.textContent =
			'Проанализировано ' +
			ok.length +
			' из ' +
			outcomes.length +
			' профилей · ' +
			(meta.demo ? 'демо-снимок OpenDota' : 'данные OpenDota') +
			' · ' +
			timeStr +
			(meta.elapsed != null ? ' · ' + (meta.elapsed / 1000).toFixed(1) + ' с' : '');

		renderSummary(outcomes, ok, bad);

		const team = D2O.Predictor.aggregateTeam(
			ok.map(function (o) {
				return o.pred;
			})
		);
		renderTeamPanel(team, ok.length);

		els.playerCards.innerHTML = outcomes
			.map(function (o, i) {
				return o.ok ? renderPlayerCard(o, i) : renderErrorCard(o, i);
			})
			.join('');

		if (!ok.length) {
			els.errorBox.innerHTML =
				'<b>Не удалось проанализировать ни один профиль.</b> Частые причины: закрытый профиль Dotabuff, опечатка в ID, временный таймаут или лимит запросов OpenDota. Попробуйте ещё раз через минуту или добавьте API-ключ OpenDota.';
			els.errorBox.classList.remove('hidden');
		} else {
			els.errorBox.classList.add('hidden');
			els.errorBox.innerHTML = '';
		}
	}

	/* ----------------------------------------------------------------------
	   Демо, обновление, API-ключ
	   ---------------------------------------------------------------------- */

	function runDemo() {
		if (state.analyzing) return;
		const demo = D2O.OpenDota.getDemoPlayers();
		if (!demo.length) {
			showToast('Демо-данные не загружены');
			return;
		}
		clearSearchResults();
		setSearchStatus('', '');
		state.values = demo.map(function (p) {
			return dotabuffUrl(p.accountId || p.id);
		});
		renderRows();
		runAnalysis({ demo: true });
	}

	function bindEvents() {
		els.addPlayerBtn.addEventListener('click', function () {
			if (state.analyzing || state.values.length >= MAX_PLAYERS) return;
			state.values.push('');
			renderRows(state.values.length - 1);
		});

		els.analyzeBtn.addEventListener('click', function () {
			runAnalysis();
		});

		els.demoBtn.addEventListener('click', function () {
			runDemo();
		});

		els.reanalyzeBtn.addEventListener('click', function () {
			if (state.analyzing) return;
			if (state.demo) {
				runDemo();
			} else {
				runAnalysis({ noCache: true });
			}
		});

		els.apiKeyToggle.addEventListener('click', function () {
			const willShow = els.apiKeyRow.classList.contains('hidden');
			els.apiKeyRow.classList.toggle('hidden');
			if (willShow) {
				els.apiKeyInput.value = D2O.OpenDota.getApiKey();
				els.apiKeyInput.focus();
			}
		});

		els.apiKeySave.addEventListener('click', function () {
			const value = els.apiKeyInput.value.trim();
			const saved = D2O.OpenDota.setApiKey(value);
			els.apiKeyRow.classList.add('hidden');
			if (saved) {
				els.apiKeyToggle.textContent = value ? 'API-ключ OpenDota · сохранён' : 'API-ключ OpenDota';
				showToast(value ? 'API-ключ сохранён в браузере' : 'API-ключ удалён');
			} else {
				showToast('Не удалось сохранить ключ в браузере');
			}
		});

		els.apiKeyInput.addEventListener('keydown', function (e) {
			if (e.key === 'Enter') {
				e.preventDefault();
				els.apiKeySave.click();
			}
		});

		els.nickSearchBtn.addEventListener('click', function () {
			searchByNick();
		});

		els.nickInput.addEventListener('keydown', function (e) {
			if (e.key === 'Enter') {
				e.preventDefault();
				searchByNick();
			}
		});

		els.nickChips.addEventListener('click', function (e) {
			const chip = e.target.closest ? e.target.closest('.nick-chip') : null;
			if (!chip || chip.disabled || state.analyzing || state.searching) return;
			searchByNick(chip.getAttribute('data-nick') || '');
		});

		els.searchResults.addEventListener('click', function (e) {
			const addBtn = e.target.closest ? e.target.closest('.found-add') : null;
			if (addBtn) {
				if (addBtn.disabled) return;
				addEnemyById(Number(addBtn.getAttribute('data-id')), {
					name: addBtn.getAttribute('data-name') || '',
				});
				return;
			}
			const moreBtn = e.target.closest ? e.target.closest('.found-more') : null;
			if (moreBtn) {
				state.searchShown += SEARCH_PAGE;
				renderSearchResults();
			}
		});
	}

	function init() {
		els.playersList = $('playersList');
		els.addPlayerBtn = $('addPlayerBtn');
		els.analyzeBtn = $('analyzeBtn');
		els.analyzeBtnLabel = $('analyzeBtnLabel');
		els.demoBtn = $('demoBtn');
		els.reanalyzeBtn = $('reanalyzeBtn');
		els.limitNote = $('limitNote');
		els.formError = $('formError');
		els.progressPanel = $('progressPanel');
		els.progressTitle = $('progressTitle');
		els.progressRows = $('progressRows');
		els.results = $('results');
		els.resultsSubtitle = $('resultsSubtitle');
		els.demoBadge = $('demoBadge');
		els.summary = $('summary');
		els.teamPanel = $('teamPanel');
		els.playerCards = $('playerCards');
		els.errorBox = $('errorBox');
		els.apiKeyToggle = $('apiKeyToggle');
		els.apiKeyRow = $('apiKeyRow');
		els.apiKeyInput = $('apiKeyInput');
		els.apiKeySave = $('apiKeySave');
		els.nickInput = $('nickInput');
		els.nickSearchBtn = $('nickSearchBtn');
		els.nickSearchLabel = $('nickSearchLabel');
		els.nickSearchSpinner = $('nickSearchSpinner');
		els.nickSearchIcon = $('nickSearchIcon');
		els.nickChips = $('nickChips');
		els.searchStatus = $('searchStatus');
		els.searchResults = $('searchResults');
		els.toast = $('toast');

		const countEls = document.querySelectorAll('[data-hero-count]');
		countEls.forEach(function (el) {
			el.textContent = String(D2O.Heroes.list.length);
		});

		if (D2O.OpenDota.getApiKey()) {
			els.apiKeyToggle.textContent = 'API-ключ OpenDota · сохранён';
		}

		bindEvents();
		renderRows();
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', init);
	} else {
		init();
	}
})();
