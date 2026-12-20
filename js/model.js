// Небольшая нейросеть (MLP) на чистом JavaScript.
// Архитектура: входы -> скрытый слой (tanh) -> один выход (sigmoid), обучение SGD + momentum.
(function () {
	'use strict';

	const D2O = (window.D2O = window.D2O || {});

	function mulberry32(seed) {
		let a = seed >>> 0;
		return function () {
			a |= 0;
			a = (a + 0x6d2b79f5) | 0;
			let t = Math.imul(a ^ (a >>> 15), 1 | a);
			t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
			return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
		};
	}

	function sigmoid(z) {
		if (z >= 0) {
			const e = Math.exp(-z);
			return 1 / (1 + e);
		}
		const e = Math.exp(z);
		return e / (1 + e);
	}

	class MLP {
		constructor(nIn, nHid, seed) {
			this.nIn = nIn;
			this.nHid = nHid;
			this.rng = mulberry32(seed || 1);

			const r1 = Math.sqrt(2 / (nIn + nHid));
			const r2 = Math.sqrt(2 / (nHid + 1));

			this.w1 = new Float64Array(nHid * nIn);
			this.b1 = new Float64Array(nHid);
			this.w2 = new Float64Array(nHid);
			this.b2 = 0;

			for (let i = 0; i < this.w1.length; i++) {
				this.w1[i] = (this.rng() * 2 - 1) * r1;
			}
			for (let i = 0; i < nHid; i++) {
				this.w2[i] = (this.rng() * 2 - 1) * r2;
			}

			// Импульс для SGD
			this.vw1 = new Float64Array(this.w1.length);
			this.vb1 = new Float64Array(nHid);
			this.vw2 = new Float64Array(nHid);
			this.vb2 = 0;
		}

		forward(x) {
			const nIn = this.nIn;
			const nHid = this.nHid;
			const h = new Float64Array(nHid);

			for (let j = 0; j < nHid; j++) {
				let s = this.b1[j];
				const off = j * nIn;
				for (let i = 0; i < nIn; i++) {
					s += this.w1[off + i] * x[i];
				}
				h[j] = Math.tanh(s);
			}

			let z = this.b2;
			for (let j = 0; j < nHid; j++) {
				z += this.w2[j] * h[j];
			}

			return { h: h, out: sigmoid(z) };
		}

		predict(x) {
			return this.forward(x).out;
		}

		// samples: [{ x: ArrayLike<number>, y: 0|1 }]
		train(samples, opts) {
			opts = opts || {};
			const epochs = opts.epochs || 160;
			const baseLr = opts.lr || 0.06;
			const momentum = opts.momentum != null ? opts.momentum : 0.85;
			const l2 = opts.l2 != null ? opts.l2 : 0.00005;

			const n = samples.length;
			if (!n) {
				return 0;
			}

			const nIn = this.nIn;
			const nHid = this.nHid;
			const order = new Uint32Array(n);
			for (let i = 0; i < n; i++) {
				order[i] = i;
			}

			const x = new Float64Array(nIn);
			const h = new Float64Array(nHid);
			const dh = new Float64Array(nHid);
			let finalLoss = 0;

			for (let ep = 0; ep < epochs; ep++) {
				for (let i = n - 1; i > 0; i--) {
					const j = Math.floor(this.rng() * (i + 1));
					const t = order[i];
					order[i] = order[j];
					order[j] = t;
				}

				const lr = baseLr * (0.35 + 0.65 * (1 - ep / epochs));
				let loss = 0;

				for (let k = 0; k < n; k++) {
					const sample = samples[order[k]];
					for (let i = 0; i < nIn; i++) {
						x[i] = sample.x[i];
					}

					// Прямой проход
					let z = this.b2;
					for (let j = 0; j < nHid; j++) {
						let sum = this.b1[j];
						const off = j * nIn;
						for (let i = 0; i < nIn; i++) {
							sum += this.w1[off + i] * x[i];
						}
						h[j] = Math.tanh(sum);
						z += this.w2[j] * h[j];
					}

					const out = sigmoid(z);
					const p = Math.min(1 - 1e-7, Math.max(1e-7, out));
					loss += -(sample.y * Math.log(p) + (1 - sample.y) * Math.log(1 - p));

					// Обратный проход
					const dz = out - sample.y;

					this.vb2 = momentum * this.vb2 - lr * dz;
					this.b2 += this.vb2;

					for (let j = 0; j < nHid; j++) {
						const w2old = this.w2[j];
						const gw = dz * h[j] + l2 * w2old;
						this.vw2[j] = momentum * this.vw2[j] - lr * gw;
						this.w2[j] = w2old + this.vw2[j];
						dh[j] = dz * w2old * (1 - h[j] * h[j]);
					}

					for (let j = 0; j < nHid; j++) {
						const d = dh[j];
						this.vb1[j] = momentum * this.vb1[j] - lr * d;
						this.b1[j] += this.vb1[j];
						const off = j * nIn;
						for (let i = 0; i < nIn; i++) {
							const w1old = this.w1[off + i];
							const gw = d * x[i] + l2 * w1old;
							this.vw1[off + i] = momentum * this.vw1[off + i] - lr * gw;
							this.w1[off + i] = w1old + this.vw1[off + i];
						}
					}
				}

				finalLoss = loss / n;
			}

			return finalLoss;
		}
	}

	D2O.MLP = MLP;
	D2O.mulberry32 = mulberry32;
})();
