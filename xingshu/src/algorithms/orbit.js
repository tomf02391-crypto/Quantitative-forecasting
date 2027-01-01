// 职责：Orbit v8 的 25 个算法（原公式移植），统一 predict(history) 接口。
// algorithms-orbit.js — 星枢 Orbit v8 的 25 个算法（纯函数抽取）
//
// 来源：orbit/index.html 的 Algorithms 对象（ALGO_META 列出的 25 个算法），
// 由脚本按大括号配平精确抽取原对象代码，仅补 CONFIG/Utils 两个依赖桩，
// 公式、权重、结构保护（_killGuard：kill 只落大单/小双）、交叉维度旁证
// （refineWithCrossDimensions，只记录不改结论）均与原页面一致，非近似重写。
//
// 适配层说明（与原页面的差异，仅此三处）：
// 1. 输入统一为升序 history（最后一项最新），内部按原 predict 入口组装
//    history3/prevGroup/prevSum/currentNums/fullHistoryPrev 后调用原 predict。
// 2. 历史不足或原算法返回 '--' 时，回退结构先验默认
//    （kill 大单，pair 小单+大双，confidence 76.9），不抛错。
// 3. chase_0_27 原 confidence 为 null（特码不输出置信度），此处映射为 50
//    以满足统一返回契约；其 kill/pair 仍为原公式经结构保护后的结果。
//
// 注意：回测已证实这些算法未优于分布先验（见 docs/backtest-report.md），
// 结构保护的 76.9% 是杀低概率形态的理论下限，不是算法预测能力。

const CONFIG = {
  COMBOS: ['大单', '大双', '小单', '小双'],
  THEORETICAL_P: { '大单': 0.231, '大双': 0.269, '小单': 0.269, '小双': 0.231 },
  DIRICHLET_STRENGTH: 12,
  EXTREME_P: 0.001,
  KILL_GUARD: ['大单', '小双'],
  KILL_CEILING: 76.9,
  COMBO_MAP: {
    '小单': ['大单', '小双'],
    '小双': ['大双', '小单'],
    '大单': ['大双', '小单'],
    '大双': ['小双', '大单'],
  },
  ALGORITHM_NAMES: {
    meta_ensemble_pro: '星云融合Pro', bayes_lowpair: '贝叶斯择杀', structural: '结构先验',
    double_group: '双子星', multi_dim_score: '多维星谱', chase_0_27: '极值追星',
    fusion_vote: '星系融合', shuying_v1: '星轨·天璇', shuying_v2: '星轨·天枢',
    module1: '逆行星', module2: '轨道捕手', module3: '冷热星探', module4: '引力锚点',
    module5: '超新星', jingpai: '北辰派', fengpai: '流星派', tongpai: '银河派',
    qisha: '奇点杀', yisha: '异轨杀', shisha: '势能杀', modchain: '星链法',
    wuji: '无垠算法', meta_ensemble: '星云融合', value_invest: '低估回补',
    mean_reversion: '均值回归',
  },
};

const Utils = {
  judgeSizeOdd(total) {
    return `${total >= 14 ? '大' : '小'}${Math.abs(total) % 2 === 1 ? '单' : '双'}`;
  },
  getPredictFromKill(kill) {
    return CONFIG.COMBO_MAP[kill] || ['--', '--'];
  },
};

const Algorithms = {
            // ========== 结构保护（所有融合算法的公共约束）==========
            // 四形态精确概率：大单/小双各 23.1%，大双/小单各 26.9%。
            // 杀组只允许落在低概率形态，命中率下限即被抬到 76.9%；
            // 模型信号仅用于在两个低概率形态之间做无偏选择。
            _killGuard(candidate, scores) {
                const LOW = (CONFIG.KILL_GUARD && CONFIG.KILL_GUARD.length === 2)
                    ? CONFIG.KILL_GUARD
                    : ['大单', '小双'];
                if (LOW.includes(candidate)) return candidate;
                const a = LOW[0], b = LOW[1];
                const sa = scores ? (scores[a] || 0) : 0;
                const sb = scores ? (scores[b] || 0) : 0;
                return sa <= sb ? a : b;
            },
            // 保护后重新取双组推荐：剩余三形态中得分最高的两个
            // 统一标记：任何 JSON 形态的预测结果都补上结构保护元数据
            _markGuard(pred) {
                if (pred && typeof pred === 'object' && pred.killGroup && pred.killGroup !== '--') {
                    pred.structuralGuard = true;
                    pred.theoreticalHit = CONFIG.KILL_CEILING || 76.9;
                }
                return pred;
            },
            _combosWithGuard(kill, scores) {
                const rest = CONFIG.COMBOS.filter((c) => c !== kill);
                if (!scores) {
                    const fromKill = Utils.getPredictFromKill(kill);
                    return [fromKill[0], fromKill[1]];
                }
                rest.sort((a, b) => (scores[b] || 0) - (scores[a] || 0));
                return [rest[0], rest[1]];
            },
            // ----- 基础模块 -----
            module1(prevGroup) {
                const map = { "大双":"小双", "小双":"大单", "大单":"小单", "小单":"大双" };
                return map[prevGroup] || null;
            },
            module2(recentSums) {
                // 趋势捕手：基于近期和值趋势方向始终产出预测
                if (!recentSums || recentSums.length === 0) return "大双";
                const last3 = recentSums.slice(0, Math.min(3, recentSums.length));
                const last5 = recentSums.slice(0, Math.min(5, recentSums.length));
                const avg3 = last3.reduce((a,b)=>a+b,0) / last3.length;
                const avg5 = last5.reduce((a,b)=>a+b,0) / last5.length;
                const trend = avg3 - avg5; // 正=上升趋势，负=下降趋势
                // 极端连续情况（原始逻辑保留，作为强信号）
                const last4 = recentSums.slice(0, Math.min(4, recentSums.length));
                if (last4.length === 4 && last4.every(v => v <= 13)) return "大双";
                if (last3.every(v => v <= 13)) return "大单";
                if (last4.length === 4 && last4.every(v => v >= 14)) return "小单";
                if (last3.every(v => v >= 14)) return "小双";
                // 趋势梯度预测：根据趋势方向和强度选择杀组
                if (trend > 2) return "小单";   // 强上升趋势→杀小单
                if (trend > 0.5) return "小双";  // 弱上升趋势→杀小双
                if (trend < -2) return "大双";   // 强下降趋势→杀大双
                if (trend < -0.5) return "大单"; // 弱下降趋势→杀大单
                // 趋势不明显时，根据均值偏离选择
                return avg3 > 14 ? "小双" : "大单";
            },
            module3(historyGroups) {
                // 冷热探针：始终找出最该杀的组合
                if (!historyGroups || historyGroups.length === 0) return "大双";
                const findMiss = (target) => { const idx = historyGroups.findIndex(g => g === target); return idx === -1 ? historyGroups.length : idx; };
                const daDanMiss = findMiss("大单"), daShuangMiss = findMiss("大双");
                const recent5 = historyGroups.slice(0, 5);
                const xiaoDanCnt = recent5.filter(g => g === "小单").length;
                // 原始强信号保留
                if (daDanMiss >= 5) return "小双";
                if (daShuangMiss >= 5) return "小单";
                if (xiaoDanCnt >= 3) return "大双";
                // 梯度预测：统计近期各组合频率，杀最热的
                const recent10 = historyGroups.slice(0, Math.min(10, historyGroups.length));
                const freq = { "小单": 0, "小双": 0, "大单": 0, "大双": 0 };
                recent10.forEach(g => { if (freq[g] !== undefined) freq[g]++; });
                // 遗漏值：越大越冷，越该保留；越小越热，越该杀
                const scores = {};
                for (const c of ["小单", "小双", "大单", "大双"]) {
                    const miss = findMiss(c);
                    // 得分 = 频率权重 - 遗漏权重，越高越该杀
                    scores[c] = freq[c] * 2 - miss * 0.5;
                }
                // 选择得分最高（最热）的组合杀掉
                let maxScore = -Infinity, kill = "大双";
                for (const c of ["小单", "小双", "大单", "大双"]) {
                    if (scores[c] > maxScore) { maxScore = scores[c]; kill = c; }
                }
                return this._killGuard(kill, null);
            },
            module4(lastSum) {
                // 银河锚点：基于锚点14的均值回归始终产出预测
                if (lastSum === undefined || lastSum === null || isNaN(lastSum)) return "大双";
                if (lastSum === 14) return "大双"; // 锚点信号保留
                const deviation = lastSum - 14; // 正=偏大，负=偏小
                if (deviation >= 6) return "大双";   // 极大偏移→杀大双
                if (deviation >= 3) return "大单";   // 中等偏大→杀大单
                if (deviation > 0) return "小双";    // 轻微偏大→杀小双
                if (deviation <= -6) return "小单";  // 极小偏移→杀小单
                if (deviation <= -3) return "小双"; // 中等偏小→杀小双
                return "大单";                        // 轻微偏小→杀大单
            },
            module5(x,y,z) {
                // 修复：处理全零情况，避免 NaN 和 Infinity
                let N = x*100 + y*10 + z, S = x+y+z;
                if (S === 0) S = 1; // 防止除零
                let A = N+S, B = A;
                // 安全乘法：零值用1替代避免归零
                const sx = x!==0 ? x : 1, sy = y!==0 ? y : 1, sz = z!==0 ? z : 1;
                B *= sx * sy * sz;
                let temp = B;
                temp /= Math.sqrt(sx); temp /= Math.sqrt(sy); temp /= Math.sqrt(sz);
                temp = Math.floor(temp);
                if (S!==0) temp = Math.floor(temp / S);
                let R = temp * S, lastTwo = Math.abs(R % 100);
                let size = lastTwo < 50 ? "小" : "大", parity = (Math.abs(R) % 2 === 0) ? "双" : "单";
                const pred = size + parity, opposite = { "小单":"大双", "小双":"大单", "大单":"小双", "大双":"小单" };
                return this._killGuard(opposite[pred] || null, null);
            },
            fusionVote(history, prevGroup, prevSum, currentNums, weights=[1,1,1,1,1]) {
                // 结构保护在末尾统一应用
                const rev = history.slice().reverse();
                const histGroups = rev.map(h => h.combo);
                const histSums = rev.map(h => h.sum);
                const votes = [
                    this.module1(prevGroup), this.module2(histSums),
                    this.module3(histGroups), this.module4(prevSum),
                    this.module5(currentNums[0], currentNums[1], currentNums[2])
                ];
                const cnt = { "小单":0, "小双":0, "大单":0, "大双":0 };
                votes.forEach((v,i) => { if (v && cnt[v]!==undefined) cnt[v] += weights[i]; });
                let maxV = -Infinity, winner = "小单";
                for (const g of ["小单","小双","大单","大双"]) if (cnt[g] > maxV) { maxV = cnt[g]; winner = g; }
                // 结构保护：票选出的是"要杀的形态"，若落在高概率形态则改杀低概率者
                return this._killGuard(winner, cnt);
            },
            // ----- 树影/特色算法 -----
            shuyingV1(historyData) {
                if (!historyData || historyData.length < 3) return { killGroup:'--', predictCombos:['--','--'] };
                const [h1,h2,h3] = historyData;
                const mul28 = h3.sum * 28, subPart = (h1.sum + h2.sum + h3.sum) * 3.14;
                const intPart = Math.floor((mul28 - subPart) / 28);
                const kill = Utils.judgeSizeOdd(intPart);
                return { killGroup: kill, predictCombos: Utils.getPredictFromKill(kill) };
            },
            shuyingV2(historyData) {
                if (!historyData || historyData.length < 3) return { killGroup:'--', predictCombos:['--','--'] };
                const [h1,h2,h3] = historyData;
                const num1 = parseInt(`${h1.nums[0]}${h2.nums[1]}${h1.nums[2]}`) || 0;
                const num2 = parseInt(`${h3.nums[0]}${h2.nums[1]}${h3.nums[2]}`) || 0;
                const intPart = Math.floor(((num1 + num2) / 28) / 3.14);
                const kill = Utils.judgeSizeOdd(intPart);
                return { killGroup: kill, predictCombos: Utils.getPredictFromKill(kill) };
            },
            jingpai(history) {
                if (history.length < 3) return null;
                const A = history[history.length-3], B = history[history.length-2], C = history[history.length-1];
                const tail = (x) => x % 10, first = (x) => parseInt(String(x)[0]) || 0;
                const val1 = tail(A.sum + B.nums[1] + C.sum);
                const val2 = first(A.nums[2] + B.nums[1] + A.nums[1] + C.sum);
                const val3 = tail(A.nums[0] + B.nums[1] + A.sum);
                const total = (val1 + val2 + val3) % 4;
                return ["小单","小双","大单","大双"][total];
            },
            fengpai(history) {
                if (history.length < 3) return null;
                const A = history[history.length-3], B = history[history.length-2];
                const result = A.nums[1] + A.nums[2] + B.nums[0] + B.nums[2] - A.nums[0] - B.nums[1];
                const idx = Math.abs(result) % 4;
                return ["小单","小双","大单","大双"][idx];
            },
            tongpai(history) {
                if (history.length < 3) return null;
                const A = history[history.length-3], B = history[history.length-2], C = history[history.length-1];
                const tail = (x) => x % 10;
                const val1 = tail(A.nums[0] + A.nums[1] + A.sum);
                const val2 = tail(B.nums[0] + B.nums[2] + C.nums[0]);
                const val3 = tail(B.nums[1] + C.nums[1] + C.nums[2]);
                const total = (val1 + val2 + val3) % 4;
                return ["小单","小双","大单","大双"][total];
            },
            qisha(history) {
                if (history.length < 3) return null;
                const A = history[history.length-3], B = history[history.length-2], C = history[history.length-1];
                const val = (A.nums[1] + B.nums[1] + C.sum) % 10;
                return (val >= 5 ? "大" : "小") + (val % 2 ? "单" : "双");
            },
            yisha(history) {
                if (history.length < 3) return null;
                const A = history[history.length-3], B = history[history.length-2], C = history[history.length-1];
                const val = (A.sum % 10 + B.sum % 10 + C.sum % 10) % 10;
                return (val >= 5 ? "大" : "小") + (val % 2 ? "单" : "双");
            },
            shisha(history) {
                if (history.length < 40) return null;
                const recent = history.slice(-20), prev = history.slice(-40,-20);
                const ratios = (seq) => {
                    if (!seq.length) return [0,0];
                    const big = seq.filter(p=>p.sum>=14).length, odd = seq.filter(p=>p.sum%2).length;
                    return [big/seq.length, odd/seq.length];
                };
                const [bigR, oddR] = ratios(recent), [bigP, oddP] = ratios(prev);
                const predSize = bigR > bigP ? "大" : "小", predParity = oddR > oddP ? "单" : "双";
                const pred = predSize + predParity;
                const opposite = { "小单":"大双", "小双":"大单", "大单":"小双", "大双":"小单" };
                return opposite[pred] || null;
            },
            modchain(history) {
                if (!history || history.length < 1) return null;
                const latest = history[history.length-1];
                const a1=latest.nums[0], b1=latest.nums[1], c1=latest.nums[2];
                const h1 = (a1*a1 + b1*b1 + c1*c1) % 28;
                const h2 = (a1*7 + b1*3 + c1*5) % 28;
                const h3 = (h1 + h2*2 + 7) % 28;
                const size = h3 < 14 ? '小' : '大', parity = (h3 % 2 === 0) ? '双' : '单';
                return size + parity;
            },
            wuji(history) {
                if (!history || history.length < 10) return { killGroup: '--', predictCombos: ['--','--'], confidence: 0 };
                const combos = ['小单','小双','大单','大双'], recent = history.slice(-30);
                const freq = { '小单':0, '小双':0, '大单':0, '大双':0 };
                for (const d of recent) if (freq[d.combo] !== undefined) freq[d.combo]++;
                const minFreq = Math.min(...Object.values(freq));
                const freqKill = Object.keys(freq).find(k => freq[k] === minFreq) || '大单';
                const maxFreq = Math.max(...Object.values(freq));
                const freqConf = Math.min(100, 50 + (maxFreq - minFreq) * 5);
                const miss = { '小单':0, '小双':0, '大单':0, '大双':0 };
                const lastIdx = history.length - 1;
                for (const c of combos) {
                    let idx = lastIdx;
                    while (idx >= 0 && history[idx].combo !== c) idx--;
                    miss[c] = lastIdx - idx;
                }
                const maxMiss = Math.max(...Object.values(miss));
                const missKill = Object.keys(miss).find(k => miss[k] === maxMiss) || '大单';
                const missConf = Math.min(100, 30 + maxMiss * 4);
                const lastCombo = history[lastIdx].combo;
                const transMatrix = {};
                for (const c of combos) {
                    transMatrix[c] = {};
                    for (const d of combos) transMatrix[c][d] = 0;
                }
                for (let i=0; i<history.length-1; i++) {
                    const from = history[i].combo, to = history[i+1].combo;
                    if (transMatrix[from] && transMatrix[from][to] !== undefined) transMatrix[from][to]++;
                }
                for (const c of combos) {
                    const total = Object.values(transMatrix[c]).reduce((a,b)=>a+b,0);
                    if (total>0) for (const d of combos) transMatrix[c][d] /= total;
                    else for (const d of combos) transMatrix[c][d] = 0.25;
                }
                const fromProbs = transMatrix[lastCombo] || { '小单':0.25, '小双':0.25, '大单':0.25, '大双':0.25 };
                let minProb = Infinity, transKill = '大单';
                for (const c of combos) if (fromProbs[c] < minProb) { minProb = fromProbs[c]; transKill = c; }
                const transConf = Math.min(100, Math.max(10, (1 - minProb) * 100));
                const sums = recent.map(d => d.sum);
                const highRatio = sums.filter(s => s >= 14).length / sums.length;
                const oddRatio = sums.filter(s => s % 2 === 1).length / sums.length;
                const lastSum = history[lastIdx].sum;
                let size = highRatio > 0.6 ? '小' : (highRatio < 0.4 ? '大' : (lastSum >= 14 ? '小' : '大'));
                let parity = oddRatio > 0.6 ? '双' : (oddRatio < 0.4 ? '单' : (lastSum % 2 === 1 ? '双' : '单'));
                const trendKill = size + parity;
                const trendConf = Math.min(100, 50 + Math.abs(highRatio - 0.5) * 80 + Math.abs(oddRatio - 0.5) * 40);
                const weights = [0.25, 0.30, 0.25, 0.20];
                const methodKills = [freqKill, missKill, transKill, trendKill];
                const methodConfs = [freqConf, missConf, transConf, trendConf];
                const votes = { '小单':0, '小双':0, '大单':0, '大双':0 };
                for (let i=0; i<4; i++) {
                    const k = methodKills[i];
                    if (votes[k] !== undefined) votes[k] += weights[i] * (methodConfs[i] / 100);
                }
                let maxVote = -1, kill = '大单';
                for (const c of combos) if (votes[c] > maxVote) { maxVote = votes[c]; kill = c; }
                const avgConf = methodConfs.reduce((a,b)=>a+b,0) / 4;
                // V3.1修复：添加置信度下限和归一化，防止NaN或过低
                const voteRatio = Math.min(1, Math.max(0, maxVote / 0.8));
                const confidence = Math.round(Math.min(100, Math.max(30, avgConf * voteRatio)));
                return { killGroup: kill, predictCombos: Utils.getPredictFromKill(kill), confidence: confidence };
            },

            // ========== V2新增：结构先验算法（全场唯一可数学证明的免费信息） ==========
            // PC28 三个0-9数字共1000种有序组合，精确枚举得四组合概率：
            //   大双/小单 = 26.9%（269/1000），大单/小双 = 23.1%（231/1000）
            //   （成因：和值13=单、14=双且为分布双峰，大小与单双负相关）
            // 策略：永远杀低概率组（命中率76.9% vs 随机杀75%），推荐高概率组
            structuralPrior(history) {
                // 结构先验 v6：精确概率锚定 + 多窗口冷热差 + 软置信度
                // P(大双)=P(小单)=0.269, P(大单)=P(小双)=0.231
                // 杀组只在低概率对内选择 → 理论下限命中率 76.9%
                const lowProb = ['大单', '小双'];
                const highProb = ['大双', '小单'];
                const theo = (CONFIG.THEORETICAL_P || { '大单': 0.231, '小双': 0.231 });
                const hist = history || [];
                // 多窗口频率（短窗更敏感，长窗更稳）
                const windows = [12, 24, 48];
                const scores = { '大单': 0, '小双': 0 };
                let totalW = 0;
                for (const w of windows) {
                    const recent = hist.slice(-w);
                    if (recent.length < 6) continue;
                    const cnt = { '大单': 0, '小双': 0 };
                    recent.forEach(d => { if (cnt[d.combo] !== undefined) cnt[d.combo]++; });
                    const n = recent.length;
                    // 相对理论期望的超额/不足（冷 = 负偏差）
                    const weight = 1 / Math.sqrt(w); // 短窗权重更高
                    for (const c of lowProb) {
                        const emp = cnt[c] / n;
                        const excess = emp - (theo[c] || 0.231);
                        scores[c] += excess * weight; // 越高越热 → 不适合杀
                    }
                    totalW += weight;
                }
                // 无足够样本时回退到等权
                let kill;
                if (totalW < 1e-6) {
                    kill = lowProb[0];
                } else {
                    // 杀更冷（score 更低）的一方
                    kill = scores['大单'] <= scores['小双'] ? '大单' : '小双';
                }
                // 软置信度：结构基线 76.9% ± 冷热差距带来的微调（幅度有限）
                const gap = totalW > 0 ? Math.abs(scores['大单'] - scores['小双']) / totalW : 0;
                const conf = Math.round(Math.min(82, Math.max(74, 76.9 + gap * 40)));
                return {
                    killGroup: kill,
                    predictCombos: [highProb[0], highProb[1]],
                    confidence: conf,
                    structuralGuard: true,
                    theoreticalHit: 76.9,
                    coldGap: +gap.toFixed(4)
                };
            },

            // ========== v7 贝叶斯低概率对择杀 (bayes_lowpair) ==========
            // 只在 {大单, 小双} 上分配后验；信号弱回退 structuralPrior。
            // 所有特征仅用 t-1 及更早数据，禁止未来信息。
            bayesLowPair(history) {
                const LOW = ['大单', '小双'];
                const HIGH = ['大双', '小单'];
                const theo = CONFIG.THEORETICAL_P || { '大单': 0.231, '大双': 0.269, '小单': 0.269, '小双': 0.231 };
                const hist = Array.isArray(history) ? history.filter(d => d && CONFIG.COMBOS.includes(d.combo)) : [];
                if (hist.length < 12) {
                    const fb = this.structuralPrior(hist);
                    return Object.assign({}, fb, { mode: 'fallback', reason: '样本不足', factors: [] });
                }

                const last = hist[hist.length - 1];
                const n = hist.length;
                const combosHist = hist.map(d => d.combo);
                const sums = hist.map(d => d.sum);

                // ---- 因子：每个返回 log-odds 偏向「杀大单」(正=更倾向杀大单) ----
                const factors = [];

                // F1 多窗口冷热（相对理论）：热→更该杀
                {
                    let score = 0, wsum = 0;
                    for (const w of [12, 24, 48]) {
                        if (n < w) continue;
                        const slice = hist.slice(-w);
                        const cnt = { '大单': 0, '小双': 0 };
                        slice.forEach(d => { if (cnt[d.combo] !== undefined) cnt[d.combo]++; });
                        const wt = 1 / Math.sqrt(w);
                        const excessDan = cnt['大单'] / slice.length - theo['大单'];
                        const excessShuang = cnt['小双'] / slice.length - theo['小双'];
                        // excess 越大越热 → 正分倾向杀大单
                        score += (excessDan - excessShuang) * wt;
                        wsum += wt;
                    }
                    const lo = wsum > 0 ? score / wsum * 8 : 0; // 放大到合理 log-odds 量级
                    factors.push({ id: 'cold_hot', name: '多窗口冷热', logOdds: lo });
                }

                // F2 一阶转移：P(next=大单|last) vs P(next=小双|last)，加平滑
                {
                    const from = last.combo;
                    let toDan = 0, toShuang = 0, total = 0;
                    for (let i = 0; i < n - 1; i++) {
                        if (combosHist[i] === from) {
                            total++;
                            if (combosHist[i + 1] === '大单') toDan++;
                            if (combosHist[i + 1] === '小双') toShuang++;
                        }
                    }
                    const a = 1.5;
                    const pDan = (toDan + a * theo['大单']) / (total + a);
                    const pShuang = (toShuang + a * theo['小双']) / (total + a);
                    // 转移概率高 → 更可能出现 → 更该杀
                    const lo = Math.log(Math.max(1e-6, pDan) / Math.max(1e-6, pShuang));
                    factors.push({ id: 'markov1', name: '一阶转移', logOdds: lo });
                }

                // F3 反重复：若上期是低概率对之一，略倾向杀它（弱反持续）
                {
                    let lo = 0;
                    if (last.combo === '大单') lo = 0.35;
                    else if (last.combo === '小双') lo = -0.35;
                    // 连续重复加强
                    if (n >= 2 && hist[n - 2].combo === last.combo) lo *= 1.6;
                    factors.push({ id: 'anti_repeat', name: '反重复', logOdds: lo });
                }

                // F4 遗漏差：遗漏更长的略更「该回补」→ 更该杀（弱信号）
                {
                    const miss = { '大单': n, '小双': n };
                    for (let i = n - 1; i >= 0; i--) {
                        if (miss['大单'] === n && combosHist[i] === '大单') miss['大单'] = n - 1 - i;
                        if (miss['小双'] === n && combosHist[i] === '小双') miss['小双'] = n - 1 - i;
                        if (miss['大单'] < n && miss['小双'] < n) break;
                    }
                    // 遗漏差归一：差 10 期约 0.3 log-odds
                    const lo = (miss['大单'] - miss['小双']) / 30;
                    factors.push({ id: 'omission', name: '遗漏差', logOdds: Math.max(-0.8, Math.min(0.8, lo)) });
                }

                // F5 和值位置：近期和值偏大略倾向大形态出现（弱）
                {
                    const recent = sums.slice(-10);
                    const avg = recent.reduce((a, b) => a + b, 0) / (recent.length || 1);
                    // avg>14 → 大形态略热 → 略倾向杀大单
                    const lo = (avg - 13.5) / 20;
                    factors.push({ id: 'sum_level', name: '和值水位', logOdds: Math.max(-0.4, Math.min(0.4, lo)) });
                }

                // ---- 合成：等权 + 简单幅度裁剪 ----
                let totalLO = 0;
                factors.forEach(f => { totalLO += f.logOdds; });
                // 弱信号阈值：|总 log-odds| 过小则回退结构
                const TAU = 0.28;
                const absLO = Math.abs(totalLO);

                if (absLO < TAU) {
                    const fb = this.structuralPrior(hist);
                    return Object.assign({}, fb, {
                        mode: 'fallback',
                        reason: '信号弱，回退结构先验',
                        factors: factors.map(f => ({ name: f.name, logOdds: +f.logOdds.toFixed(3) })),
                        totalLogOdds: +totalLO.toFixed(3),
                        tau: TAU
                    });
                }

                const kill = totalLO > 0 ? '大单' : '小双';
                // 置信：结构基线 76.9 + 信号强度微调（上限 82）
                const conf = Math.round(Math.min(82, Math.max(72, 76.9 + absLO * 6)));
                const restScores = {
                    '大双': totalLO > 0 ? 1 : 0.6,
                    '小单': totalLO > 0 ? 0.6 : 1,
                    '大单': 0,
                    '小双': 0
                };
                // 推荐两个高概率
                const predictCombos = HIGH.slice();

                return {
                    killGroup: kill,
                    predictCombos,
                    confidence: conf,
                    structuralGuard: true,
                    theoreticalHit: 76.9,
                    mode: 'bayes',
                    reason: '后验选择低概率对',
                    factors: factors.map(f => ({ name: f.name, logOdds: +f.logOdds.toFixed(3) })),
                    totalLogOdds: +totalLO.toFixed(3),
                    tau: TAU
                };
            },

            // ========== 新模型 1：多维交叉数据分析 ==========
            // 维度：形态频率、和值区间、和值尾数、跨度、位置数字结构、近期转移。
            // 各维度只输出历史支持度；不将评分解释为下一期真实概率。
            crossDimensionAnalysis(history) {
                if (!Array.isArray(history)) return null;
                const valid = history.filter(d => d && Number.isFinite(d.sum) && Array.isArray(d.nums)
                    && d.nums.length === 3 && d.nums.every(Number.isFinite)
                    && CONFIG.COMBOS.includes(d.combo));
                if (valid.length < 20) return null;
                const h = valid.slice(-120), last = h[h.length - 1];
                const combos = CONFIG.COMBOS;
                const clamp = (v, lo=0, hi=1) => Math.max(lo, Math.min(hi, v));
                const band = v => v <= 6 ? '0-6' : v <= 13 ? '7-13' : v <= 20 ? '14-20' : '21-27';
                const spanBand = d => {
                    const x = Math.max(...d.nums) - Math.min(...d.nums);
                    return x <= 3 ? 'tight' : x <= 6 ? 'mid' : 'wide';
                };
                const oddCount = d => d.nums.filter(x => x % 2 !== 0).length;
                const highCount = d => d.nums.filter(x => x >= 5).length;
                const positionMask = d => d.nums.map(x => x % 2).join('');
                const featureFns = {
                    '上期形态': d => d.combo,
                    '和值区间': d => band(d.sum),
                    '和值尾数': d => String(d.sum % 10),
                    '跨度层级': d => spanBand(d),
                    '奇数个数': d => String(oddCount(d)),
                    '位置奇偶': d => positionMask(d)
                };
                // 近期基线：短窗与长窗平滑融合，避免小样本频率剧烈摆动。
                const recent = h.slice(-36);
                const counts = Object.fromEntries(combos.map(c => [c, 0]));
                recent.forEach(d => counts[d.combo]++);
                const baseRaw = Object.fromEntries(combos.map(c => [c, (counts[c] + 1.5) / (recent.length + 6)]));
                const dims = [];
                const latestFeatures = {};
                for (const [name, fn] of Object.entries(featureFns)) {
                    const key = fn(last); latestFeatures[name] = key;
                    const trans = Object.fromEntries(combos.map(c => [c, 0]));
                    let n = 0;
                    // 每个样本只使用 t-1 的特征解释 t 的结果，不读取预测目标之后的数据。
                    for (let i = 1; i < h.length; i++) {
                        if (fn(h[i - 1]) === key) {
                            trans[h[i].combo]++;
                            n++;
                        }
                    }
                    const alpha = 8; // 小样本向近期基线收缩，防止偶然共现被放大。
                    const den = n + alpha;
                    const probs = Object.fromEntries(combos.map(c => [c, (trans[c] + alpha * baseRaw[c]) / (den || 1)]));
                    const reliability = n / (n + alpha);
                    dims.push({ name, key, sample: n, reliability, probs });
                }
                const short = h.slice(-12), shortCounts = Object.fromEntries(combos.map(c => [c, 0]));
                short.forEach(d => shortCounts[d.combo]++);
                const shortBase = Object.fromEntries(combos.map(c => [c, (shortCounts[c] + 1) / (short.length + 4)]));
                const score = Object.fromEntries(combos.map(c => [c, 0.28 * baseRaw[c] + 0.12 * shortBase[c]]));
                dims.forEach(dim => combos.forEach(c => { score[c] += 0.12 * dim.probs[c]; }));
                const sumScore = combos.reduce((a,c) => a + score[c], 0) || 1;
                const support = Object.fromEntries(combos.map(c => [c, +(score[c] / sumScore * 100).toFixed(2)]));
                const ranked = combos.map(combo => ({ combo, score: +score[combo].toFixed(6) }))
                    .sort((a,b) => b.score - a.score);
                const entropy = -combos.reduce((a,c) => {
                    const q = Math.max(1e-9, score[c] / sumScore);
                    return a + q * Math.log(q);
                }, 0) / Math.log(4);
                const sums = h.slice(-20).map(d => d.sum);
                const mean = sums.reduce((a,b) => a+b, 0) / sums.length;
                const variance = sums.reduce((a,b) => a + (b-mean)**2, 0) / sums.length;
                const avgReliability = dims.reduce((a,d) => a + d.reliability, 0) / dims.length;
                return {
                    ranked, dimensions: dims.length + 2, support, sample: h.length,
                    lastCombo: last.combo, latestFeatures,
                    featureSamples: Object.fromEntries(dims.map(d => [d.name, d.sample])),
                    reliability: +(avgReliability * 100).toFixed(1),
                    entropy: +entropy.toFixed(3),
                    regime: Math.sqrt(variance) >= 7 ? '高波动' : Math.sqrt(variance) >= 4 ? '中波动' : '低波动',
                    volatility: +Math.sqrt(variance).toFixed(2)
                };
            },

            // 对全部算法统一进行交叉校准：保留算法原始结论，同时用多维条件分布做有限幅度修正。
            // 这里只在结构允许的两个低概率形态中择一，不把评分伪装成中奖概率。
            // ========== v7.3 交叉维度校准（降级为「只记录、不改结论」）==========
            // v7.2 及之前：这一步会把所有算法的杀组强制改写成「support 较低的那个」，
            //   由于 crossRisk 精确取 {0,1}（±0.45）而先验项只有 ±0.1，
            //   任何算法都翻转不了它 —— 实测 500 期 × 25 算法，最终杀组 100% 相同，
            //   算法身份对输出零影响。这不是校准，是覆盖。
            // v7.3：算法自己的判断就是最终判断；交叉维度只作为「旁证」记录在
            //   crossDimension 里供界面展示，并给出 agree/disagree 供人工判断。
            refineWithCrossDimensions(algName, rawResult, history) {
                if (!rawResult || !rawResult.killGroup || rawResult.killGroup === '--') return rawResult;
                const profile = this.crossDimensionAnalysis(history);
                if (!profile) return rawResult;
                const allowed = (CONFIG.KILL_GUARD || ['大单', '小双']).slice();
                // 结构保护仍然强制生效：杀组必须落在两个低概率形态之一。
                // 这是全系统唯一有数学依据的约束（23.1% 形态 → 命中 76.9%）。
                const baseKill = allowed.includes(rawResult.killGroup)
                    ? rawResult.killGroup
                    : this._killGuard(rawResult.killGroup, null);
                const a = allowed[0], b = allowed[1];
                const pa = profile.support[a] || 0, pb = profile.support[b] || 0;
                const gap = Math.abs(pa - pb);
                // 交叉维度倾向杀哪个：support 更低者
                const crossPreferred = pa === pb ? baseKill : (pa < pb ? a : b);

                rawResult.baseKillGroup = rawResult.killGroup;
                // 关键改动：不再覆盖 killGroup，只做结构保护收口。
                rawResult.killGroup = baseKill;
                rawResult.predictCombos = this._combosWithGuard(baseKill, null);
                rawResult.crossDimension = {
                    top: profile.ranked[0].combo,
                    support: profile.support,
                    dimensions: profile.dimensions,
                    sample: profile.sample,
                    reliability: profile.reliability,
                    entropy: profile.entropy,
                    regime: profile.regime,
                    volatility: profile.volatility,
                    baseKill,
                    preferred: crossPreferred,
                    // agree = 交叉维度与算法自身判断一致；供界面标注「旁证支持 / 旁证相左」
                    agree: crossPreferred === baseKill,
                    // 仅作记录，不参与决策
                    adjusted: false,
                    algorithm: algName,
                    lowPairGap: +gap.toFixed(2)
                };
                return rawResult;
            },

            // ========== 双组预测（终极增强版） ==========
            predictDoubleGroup(history) {
                if (!history || history.length < 20) {
                    return { predictCombos: ['--', '--'], killGroup: '--', confidence: 0 };
                }

                const combos = ['大单', '大双', '小单', '小双'];
                const n = history.length;
                const last = history[n - 1];
                const lastCombo = last.combo;
                const lastSum = last.sum;
                const recent30 = history.slice(-30);
                const recent10 = history.slice(-10);
                const sums = history.map(d => d.sum);
                const combosHistory = history.map(d => d.combo);

                // ---------- 1. 因子定义 ----------
                const factors = {};

                // ① 近期频率 (10期)
                const freq10 = {};
                recent10.forEach(d => freq10[d.combo] = (freq10[d.combo] || 0) + 1);
                factors.freq10 = (c) => (freq10[c] || 0) / 10;

                // ② 中期频率 (30期)
                const freq30 = {};
                recent30.forEach(d => freq30[d.combo] = (freq30[d.combo] || 0) + 1);
                factors.freq30 = (c) => (freq30[c] || 0) / 30;

                // ③ 一阶马尔可夫
                const trans1 = {};
                for (let i = 0; i < n - 1; i++) {
                    const from = combosHistory[i];
                    const to = combosHistory[i + 1];
                    if (!trans1[from]) trans1[from] = {};
                    trans1[from][to] = (trans1[from][to] || 0) + 1;
                }
                factors.markov1 = (c) => {
                    if (trans1[lastCombo]) {
                        const total = Object.values(trans1[lastCombo]).reduce((a, b) => a + b, 0);
                        // 拉普拉斯平滑：(count + α) / (total + α*K)，α=0.5, K=4
                        return ((trans1[lastCombo][c] || 0) + 0.5) / (total + 2);
                    }
                    return 0.25;
                };

                // ④ 二阶马尔可夫
                const trans2 = {};
                for (let i = 0; i < n - 2; i++) {
                    const key = combosHistory[i] + ',' + combosHistory[i + 1];
                    const to = combosHistory[i + 2];
                    if (!trans2[key]) trans2[key] = {};
                    trans2[key][to] = (trans2[key][to] || 0) + 1;
                }
                const lastTwoKey = (n >= 2) ? combosHistory[n - 2] + ',' + lastCombo : '';
                factors.markov2 = (c) => {
                    if (trans2[lastTwoKey]) {
                        const total = Object.values(trans2[lastTwoKey]).reduce((a, b) => a + b, 0);
                        // 拉普拉斯平滑
                        return ((trans2[lastTwoKey][c] || 0) + 0.5) / (total + 2);
                    }
                    return 0.25;
                };

                // ⑤ 和值趋势
                const avgSum = sums.reduce((a, b) => a + b, 0) / n;
                const recentAvg = recent10.reduce((a, b) => a + b.sum, 0) / 10;
                factors.trend = (c) => {
                    const isBig = c.startsWith('大');
                    let score = 0.5;
                    if (recentAvg > 14) {
                        score = isBig ? 0.3 : 0.7;
                    } else {
                        score = isBig ? 0.7 : 0.3;
                    }
                    // 连续上涨/下跌修正
                    if (n >= 3 && sums[n-1] > sums[n-2] && sums[n-2] > sums[n-3]) {
                        score = isBig ? score * 0.8 : score * 1.2;
                    } else if (n >= 3 && sums[n-1] < sums[n-2] && sums[n-2] < sums[n-3]) {
                        score = isBig ? score * 1.2 : score * 0.8;
                    }
                    return Math.min(1, Math.max(0, score));
                };

                // ⑥ 遗漏值
                const miss = {};
                combos.forEach(c => {
                    let idx = n - 1;
                    while (idx >= 0 && combosHistory[idx] !== c) idx--;
                    miss[c] = n - 1 - idx;
                });
                const maxMiss = Math.max(...Object.values(miss));
                factors.miss = (c) => (miss[c] / maxMiss);

                // ⑦ 奇偶相似匹配
                const oddRatio = recent10.filter(d => d.sum % 2 === 1).length / 10;
                let similarOdd = [];
                for (let i = 0; i < n - 11; i++) {
                    const window = history.slice(i, i + 10);
                    const ratio = window.filter(d => d.sum % 2 === 1).length / 10;
                    if (Math.abs(ratio - oddRatio) < 0.1) {
                        similarOdd.push(history[i + 10].combo);
                    }
                }
                factors.odd = (c) => {
                    if (similarOdd.length === 0) return 0.25;
                    const cnt = similarOdd.filter(s => s === c).length;
                    return cnt / similarOdd.length;
                };

                // ⑧ 大小相似匹配
                const bigRatio = recent10.filter(d => d.sum >= 14).length / 10;
                let similarBig = [];
                for (let i = 0; i < n - 11; i++) {
                    const window = history.slice(i, i + 10);
                    const ratio = window.filter(d => d.sum >= 14).length / 10;
                    if (Math.abs(ratio - bigRatio) < 0.1) {
                        similarBig.push(history[i + 10].combo);
                    }
                }
                factors.big = (c) => {
                    if (similarBig.length === 0) return 0.25;
                    const cnt = similarBig.filter(s => s === c).length;
                    return cnt / similarBig.length;
                };

                // ⑨ 三阶马尔可夫（用更长的历史上下文）
                const trans3 = {};
                for (let i = 0; i < n - 3; i++) {
                    const key3 = combosHistory[i] + ',' + combosHistory[i+1] + ',' + combosHistory[i+2];
                    const to = combosHistory[i + 3];
                    if (!trans3[key3]) trans3[key3] = {};
                    trans3[key3][to] = (trans3[key3][to] || 0) + 1;
                }
                const lastThreeKey = (n >= 3) ? combosHistory[n-3] + ',' + combosHistory[n-2] + ',' + lastCombo : '';
                factors.markov3 = (c) => {
                    if (trans3[lastThreeKey]) {
                        const total = Object.values(trans3[lastThreeKey]).reduce((a, b) => a + b, 0);
                        // 拉普拉斯平滑
                        return ((trans3[lastThreeKey][c] || 0) + 0.5) / (total + 2);
                    }
                    return 0.25;
                };

                // ⑨ 最近3期模式匹配（微观模式识别）
                const last3Pattern = combosHistory.slice(-3).join(',');
                const patternMatches = [];
                for (let i = 0; i < n - 4; i++) {
                    const pat = combosHistory.slice(i, i+3).join(',');
                    if (pat === last3Pattern) patternMatches.push(combosHistory[i+3]);
                }
                factors.pattern3 = (c) => {
                    if (patternMatches.length === 0) return 0.25;
                    return patternMatches.filter(s => s === c).length / patternMatches.length;
                };

                // ⑩ 反重复偏置（核心提升因子：刚出现的组合再出现概率降低）
                const streak = (c) => {
                    let s = 0;
                    for (let i = n - 1; i >= 0 && history[i].combo === c; i--) s++;
                    return s;
                };
                factors.antirepeat = (c) => {
                    const s = streak(c);
                    // 连续出现次数越多，再次出现概率越低（反持续效应）
                    // s=0: 0.5（中性），s=1: 0.3，s=2: 0.15，s=3+: 0.05
                    return Math.max(0.05, 0.5 - s * 0.2);
                };

                // ⑪ 均值回归因子（替换原transkill：原因子=1-markov1与markov1直接矛盾）
                // 低频组合→回归概率高→高分（推荐）；高频组合→回归概率低→低分（杀）
                factors.meanRev = (c) => {
                    const observed = factors.freq30(c);
                    return Math.max(0.05, 0.25 - observed + 0.25);
                };

                // ---------- 2. 原始得分 ----------
                const rawScores = {};
                combos.forEach(c => {
                    rawScores[c] = {
                        freq10: factors.freq10(c),
                        freq30: factors.freq30(c),
                        markov1: factors.markov1(c),
                        markov2: factors.markov2(c),
                        markov3: factors.markov3(c),
                        trend: factors.trend(c),
                        miss: factors.miss(c),
                        odd: factors.odd(c),
                        big: factors.big(c),
                        pattern3: factors.pattern3(c),
                        antirepeat: factors.antirepeat(c),
                        meanRev: factors.meanRev(c)
                    };
                });

                // ---------- 3. 动态权重（基于多窗口回测） ----------
                const factorNames = ['freq10', 'freq30', 'markov1', 'markov2', 'markov3', 'trend', 'miss', 'odd', 'big', 'pattern3', 'antirepeat', 'meanRev'];
                const factorWeights = {};
                const recentTest = history.slice(-30);
                if (recentTest.length >= 5) {
                    factorNames.forEach(fName => {
                        let hit = 0, total = 0;
                        let recentHit = 0, recentTotal = 0; // 近10期子窗口
                        for (let i = 0; i < recentTest.length - 1; i++) {
                            const hist = recentTest.slice(0, i + 1);
                            const pred = this._predictByFactor(fName, hist);
                            if (pred && pred === recentTest[i + 1].combo) hit++;
                            total++;
                            // 近10期
                            if (i >= recentTest.length - 11) {
                                if (pred && pred === recentTest[i + 1].combo) recentHit++;
                                recentTotal++;
                            }
                        }
                        const overallRate = total > 0 ? hit / total : 0.25;
                        const recentRate = recentTotal > 0 ? recentHit / recentTotal : overallRate;
                        // 综合权重：近期表现(60%) + 总体表现(40%)，最低0.2
                        const rawWeight = recentRate * 0.6 + overallRate * 0.4;
                        // V3.1：权重正则化，限制在[0.2, 1.8]范围内防止过拟合
                        factorWeights[fName] = Math.max(0.2, Math.min(1.8, 0.15 + 0.85 * rawWeight / 0.75));
                    });
                } else {
                    factorNames.forEach(f => factorWeights[f] = 1);
                }

                // ---------- 4. 加权得分 ----------
                const finalScores = {};
                combos.forEach(c => {
                    let score = 0;
                    for (const fName of factorNames) {
                        score += rawScores[c][fName] * factorWeights[fName];
                    }
                    finalScores[c] = score;
                });

                // ---------- 5. 排序 & 置信度 ----------
                const sorted = combos.slice().sort((a, b) => finalScores[b] - finalScores[a]);
                const rawKill = sorted[sorted.length - 1];
                const kill = this._killGuard(rawKill, finalScores);
                const guarded = this._combosWithGuard(kill, finalScores);
                const top1 = guarded[0];
                const top2 = guarded[1];

                const maxScore = finalScores[top1];
                const secondScore = finalScores[top2];
                const diff = maxScore - secondScore;

                let consensus = 0;
                for (const fName of factorNames) {
                    let bestC = top1;
                    let bestVal = -Infinity;
                    for (const c of combos) {
                        if (rawScores[c][fName] > bestVal) {
                            bestVal = rawScores[c][fName];
                            bestC = c;
                        }
                    }
                    if (bestC === top1) consensus++;
                }
                const consensusRate = consensus / factorNames.length;
                const confidence = Math.round((0.5 * Math.min(1, diff / 0.3) + 0.5 * consensusRate) * 100);
                const finalConfidence = Math.min(99, confidence);

                return {
                    predictCombos: [top1, top2],
                    killGroup: kill,
                    confidence: Math.min(77, finalConfidence),
                    structuralGuard: true,
                    theoreticalHit: 76.9,
                    rawScores: finalScores
                };
            },

            // 辅助：单因子预测（用于动态权重计算）
            _predictByFactor(factorName, hist) {
                if (hist.length < 2) return null;
                const combos = ['大单', '大双', '小单', '小双'];
                const lastCombo = hist[hist.length - 1].combo;
                const scores = {};
                const n = hist.length;
                const sums = hist.map(d => d.sum);
                const recent10 = hist.slice(-10);
                const recent30 = hist.slice(-30);

                combos.forEach(c => {
                    switch(factorName) {
                        case 'freq10': {
                            const cnt = recent10.filter(d => d.combo === c).length;
                            scores[c] = cnt / 10;
                            break;
                        }
                        case 'freq30': {
                            const cnt = recent30.filter(d => d.combo === c).length;
                            scores[c] = cnt / 30;
                            break;
                        }
                        case 'markov1': {
                            const trans = {};
                            for (let i = 0; i < n - 1; i++) {
                                const from = hist[i].combo;
                                const to = hist[i+1].combo;
                                if (!trans[from]) trans[from] = {};
                                trans[from][to] = (trans[from][to] || 0) + 1;
                            }
                            if (trans[lastCombo]) {
                                const total = Object.values(trans[lastCombo]).reduce((a,b)=>a+b,0);
                                // 拉普拉斯平滑
                                scores[c] = ((trans[lastCombo][c] || 0) + 0.5) / (total + 2);
                            } else scores[c] = 0.25;
                            break;
                        }
                        case 'markov2': {
                            const trans = {};
                            for (let i = 0; i < n - 2; i++) {
                                const key = hist[i].combo + ',' + hist[i+1].combo;
                                const to = hist[i+2].combo;
                                if (!trans[key]) trans[key] = {};
                                trans[key][to] = (trans[key][to] || 0) + 1;
                            }
                            const key = (n >= 2) ? hist[n-2].combo + ',' + lastCombo : '';
                            if (trans[key]) {
                                const total = Object.values(trans[key]).reduce((a,b)=>a+b,0);
                                // 拉普拉斯平滑
                                scores[c] = ((trans[key][c] || 0) + 0.5) / (total + 2);
                            } else scores[c] = 0.25;
                            break;
                        }
                        case 'trend': {
                            const avg = sums.reduce((a,b)=>a+b,0) / n;
                            const recentAvg = sums.slice(-10).reduce((a,b)=>a+b,0) / 10;
                            let score = 0.5;
                            if (recentAvg > 14) score = c.startsWith('大') ? 0.3 : 0.7;
                            else score = c.startsWith('大') ? 0.7 : 0.3;
                            if (n >= 3 && sums[n-1] > sums[n-2] && sums[n-2] > sums[n-3]) {
                                score = c.startsWith('大') ? score * 0.8 : score * 1.2;
                            } else if (n >= 3 && sums[n-1] < sums[n-2] && sums[n-2] < sums[n-3]) {
                                score = c.startsWith('大') ? score * 1.2 : score * 0.8;
                            }
                            scores[c] = Math.min(1, Math.max(0, score));
                            break;
                        }
                        case 'miss': {
                            let idx = n - 1;
                            while (idx >= 0 && hist[idx].combo !== c) idx--;
                            const missVal = n - 1 - idx;
                            const maxMiss = Math.max(...combos.map(cc => {
                                let ii = n - 1;
                                while (ii >= 0 && hist[ii].combo !== cc) ii--;
                                return n - 1 - ii;
                            }));
                            scores[c] = missVal / (maxMiss || 1);
                            break;
                        }
                        case 'odd': {
                            const oddRatio = recent10.filter(d => d.sum % 2 === 1).length / 10;
                            let similar = [];
                            for (let i = 0; i < n - 11; i++) {
                                const window = hist.slice(i, i+10);
                                const ratio = window.filter(d => d.sum % 2 === 1).length / 10;
                                if (Math.abs(ratio - oddRatio) < 0.1) similar.push(hist[i+10].combo);
                            }
                            if (similar.length === 0) scores[c] = 0.25;
                            else scores[c] = similar.filter(s => s === c).length / similar.length;
                            break;
                        }
                        case 'big': {
                            const bigRatio = recent10.filter(d => d.sum >= 14).length / 10;
                            let similar = [];
                            for (let i = 0; i < n - 11; i++) {
                                const window = hist.slice(i, i+10);
                                const ratio = window.filter(d => d.sum >= 14).length / 10;
                                if (Math.abs(ratio - bigRatio) < 0.1) similar.push(hist[i+10].combo);
                            }
                            if (similar.length === 0) scores[c] = 0.25;
                            else scores[c] = similar.filter(s => s === c).length / similar.length;
                            break;
                        }
                        case 'markov3': {
                            if (n < 4) { scores[c] = 0.25; break; }
                            const trans = {};
                            for (let i = 0; i < n - 3; i++) {
                                const key = hist[i].combo + ',' + hist[i+1].combo + ',' + hist[i+2].combo;
                                const to = hist[i+3].combo;
                                if (!trans[key]) trans[key] = {};
                                trans[key][to] = (trans[key][to] || 0) + 1;
                            }
                            const key = hist[n-3].combo + ',' + hist[n-2].combo + ',' + lastCombo;
                            if (trans[key]) {
                                const total = Object.values(trans[key]).reduce((a,b)=>a+b,0);
                                // 拉普拉斯平滑
                                scores[c] = ((trans[key][c] || 0) + 0.5) / (total + 2);
                            } else scores[c] = 0.25;
                            break;
                        }
                        case 'pattern3': {
                            if (n < 5) { scores[c] = 0.25; break; }
                            const pat = hist.slice(-3).map(h=>h.combo).join(',');
                            const matches = [];
                            for (let i = 0; i < n - 4; i++) {
                                if (hist.slice(i, i+3).map(h=>h.combo).join(',') === pat) matches.push(hist[i+3].combo);
                            }
                            if (matches.length === 0) scores[c] = 0.25;
                            else scores[c] = matches.filter(s => s === c).length / matches.length;
                            break;
                        }
                        case 'antirepeat': {
                            // 反重复：连续出现次数越多，分数越低
                            let s = 0;
                            for (let i = n - 1; i >= 0 && hist[i].combo === c; i--) s++;
                            scores[c] = Math.max(0.05, 0.5 - s * 0.2);
                            break;
                        }
                        case 'meanRev': {
                            // 均值回归：偏离理论频率25%越远，回归概率越高
                            const cnt30 = recent30.filter(d => d.combo === c).length;
                            const observed = cnt30 / Math.max(1, recent30.length);
                            scores[c] = Math.max(0.05, 0.25 - observed + 0.25);
                            break;
                        }
                        default: scores[c] = 0.25;
                    }
                });
                let best = combos[0], bestScore = -1;
                combos.forEach(c => { if (scores[c] > bestScore) { bestScore = scores[c]; best = c; } });
                return best;
            },

            // ========== 元融合超级算法（基于历史胜率的加权投票） ==========
            predictMetaEnsemble(history) {
                if (!history || history.length < 10) {
                    return { killGroup: '--', predictCombos: ['--','--'], confidence: 0 };
                }
                const combos = ['小单','小双','大单','大双'];
                const algNames = Object.keys(CONFIG.ALGORITHM_NAMES).filter(a => a !== 'meta_ensemble' && a !== 'meta_ensemble_pro' && a !== 'double_group' && a !== 'multi_dim_score' && a !== 'bayes_lowpair' && a !== 'structural');
                const votes = { '小单':0, '小双':0, '大单':0, '大双':0 };
                let totalWeight = 0;
                const validPredictions = [];
                const last = history[history.length - 1];
                const prev = history[history.length - 2];
                const history3 = history.slice(-3);
                const fullPrev = history;

                for (const alg of algNames) {
                    try {
                        const pred = this.predict(alg, history3, last.combo, last.sum, last.nums, fullPrev);
                        if (pred.killGroup === '--' || !pred.predictCombos || pred.predictCombos[0] === '--') continue;
                        validPredictions.push({ alg, pred });
                        // 统一权重：预测仅依赖历史开奖，避免统计反馈造成刷新后结果漂移
                        const weight = 1.0;
                        // 给推荐组合投票
                        for (const combo of pred.predictCombos) {
                            if (votes[combo] !== undefined) votes[combo] += weight;
                        }
                        // V3.1：杀组扣分（与Pro版一致，提升杀组准确率）
                        if (votes[pred.killGroup] !== undefined) votes[pred.killGroup] -= weight * 0.5;
                        totalWeight += weight;
                    } catch (_) {}
                }
                if (totalWeight === 0) return { killGroup: '--', predictCombos: ['--','--'], confidence: 0 };
                // 归一化并排序
                const sorted = combos.slice().sort((a, b) => votes[b] - votes[a]);
                // 结构保护：只杀低概率形态（23.1%），理论命中 76.9%
                const LOW = ['大单', '小双'];
                let kill = sorted[3];
                if (!LOW.includes(kill)) {
                    kill = votes['大单'] <= votes['小双'] ? '大单' : '小双';
                }
                const remaining = combos.filter((c) => c !== kill).sort((a, b) => votes[b] - votes[a]);
                const top1 = remaining[0];
                const top2 = remaining[1];
                // 置信度计算（杀组命中理论上限 76.9%，因此封顶 77）
                const top1Share = Math.round((votes[top1] / totalWeight) * 100);
                const agreeCount = validPredictions.filter(p => {
                    return p.pred.predictCombos.includes(top1) || p.pred.predictCombos.includes(top2);
                }).length;
                const agreement = validPredictions.length > 0 ? agreeCount / validPredictions.length : 0.25;
                const confidence = Math.min(77, Math.round(top1Share * 0.6 + agreement * 100 * 0.4));
                return { killGroup: kill, predictCombos: [top1, top2], confidence, structuralGuard: true, theoreticalHit: 76.9 };
            },

            // ========== 元融合 Pro：增强版多策略集成 ==========
            // 核心：反重复偏置 + 转移概率 + 自适应算法选择 + 贝叶斯模型平均
            predictMetaEnsemblePro(history) {
                if (!history || history.length < 10) {
                    return { killGroup: '--', predictCombos: ['--','--'], confidence: 0 };
                }
                const combos = ['小单','小双','大单','大双'];
                const n = history.length;
                const last = history[n - 1];
                const lastCombo = last.combo;
                const prev = history[n - 2] || last;
                const history3 = history.slice(-3);
                const fullPrev = history;

                // ===== 信号1：反重复偏置（核心提升因子）=====
                // 统计学原理：彩票组合存在弱反持续性，刚出现的组合再次出现的概率略低
                // 这是提升杀组准确率最有效的因子
                const antiRepeat = {};
                combos.forEach(c => antiRepeat[c] = 0);
                // 动态反重复：基于历史实际重复率调整惩罚强度
                let repeatCount = 0, totalTrans = 0;
                for (let i = 1; i < n; i++) {
                    totalTrans++;
                    if (history[i].combo === history[i-1].combo) repeatCount++;
                }
                const repeatRate = totalTrans > 0 ? repeatCount / totalTrans : 0.25;
                // 重复率越低→惩罚越大；重复率越高→惩罚越小
                const penaltyScale = Math.max(0.5, Math.min(2.0, 0.25 / Math.max(0.05, repeatRate)));
                // 一阶反重复：刚出现的组合杀掉
                antiRepeat[lastCombo] -= 1.0 * penaltyScale;
                // 二阶反重复：连续2期出现的组合强力杀掉
                if (n >= 2 && history[n-2].combo === lastCombo) {
                    antiRepeat[lastCombo] -= 0.8 * penaltyScale;
                }
                // 三阶：连续3期
                if (n >= 3 && history[n-2].combo === lastCombo && history[n-3].combo === lastCombo) {
                    antiRepeat[lastCombo] -= 0.6 * penaltyScale;
                }

                // ===== 信号2：转移概率矩阵（一阶马尔可夫）=====
                const transMatrix = {};
                combos.forEach(c => { transMatrix[c] = {}; combos.forEach(d => transMatrix[c][d] = 0); });
                for (let i = 0; i < n - 1; i++) {
                    const from = history[i].combo, to = history[i+1].combo;
                    if (transMatrix[from] && transMatrix[from][to] !== undefined) transMatrix[from][to]++;
                }
                const fromProbs = transMatrix[lastCombo] || {};
                const transTotal = Object.values(fromProbs).reduce((a,b)=>a+b, 0) || 1;
                const transProb = {};
                combos.forEach(c => transProb[c] = (fromProbs[c] || 0) / transTotal);
                // 转移概率最低的组合作为杀组候选
                let minTransProb = Infinity, transKill = combos[0];
                combos.forEach(c => {
                    if (transProb[c] < minTransProb) { minTransProb = transProb[c]; transKill = c; }
                });

                // ===== 信号3：二阶马尔可夫 =====
                const trans2 = {};
                for (let i = 0; i < n - 2; i++) {
                    const key = history[i].combo + ',' + history[i+1].combo;
                    const to = history[i+2].combo;
                    if (!trans2[key]) trans2[key] = {};
                    trans2[key][to] = (trans2[key][to] || 0) + 1;
                }
                const key2 = prev.combo + ',' + lastCombo;
                let markov2Prob = {};
                combos.forEach(c => markov2Prob[c] = 0.25);
                if (trans2[key2]) {
                    const total2 = Object.values(trans2[key2]).reduce((a,b)=>a+b, 0) || 1;
                    combos.forEach(c => markov2Prob[c] = (trans2[key2][c] || 0) / total2);
                }

                // ===== 信号4：遗漏值回归 =====
                const miss = {};
                combos.forEach(c => {
                    let idx = n - 1;
                    while (idx >= 0 && history[idx].combo !== c) idx--;
                    miss[c] = n - 1 - idx;
                });
                // 遗漏越久，回补概率越高（温和效应）
                const maxMiss = Math.max(...Object.values(miss), 1);
                const missProb = {};
                combos.forEach(c => missProb[c] = 0.5 + (miss[c] / maxMiss) * 0.15);

                // ===== 信号5：近期频率 =====
                const recent20 = history.slice(-20);
                const freq = {};
                combos.forEach(c => freq[c] = 0);
                recent20.forEach(d => { if (freq[d.combo] !== undefined) freq[d.combo]++; });
                const freqProb = {};
                combos.forEach(c => freqProb[c] = freq[c] / 20);

                // ===== 信号6：多算法投票 =====
                const algNames = Object.keys(CONFIG.ALGORITHM_NAMES).filter(a => 
                    a !== 'meta_ensemble' && a !== 'meta_ensemble_pro' && a !== 'double_group' && a !== 'multi_dim_score' && a !== 'bayes_lowpair' && a !== 'structural'
                );
                const algoVotes = {};
                combos.forEach(c => algoVotes[c] = 0);
                const validAlgoPredictions = [];
                
                for (const alg of algNames) {
                    try {
                        const pred = this.predict(alg, history3, last.combo, last.sum, last.nums, fullPrev);
                        if (pred.killGroup === '--' || !pred.predictCombos || pred.predictCombos[0] === '--') continue;
                        validAlgoPredictions.push({ alg, pred });
                        // 获取算法权重
                        // 统一权重：避免统计反馈回路导致结果漂移
                        const weight = 1.0;
                        // 推荐组合加分
                        for (const combo of pred.predictCombos) {
                            if (algoVotes[combo] !== undefined) algoVotes[combo] += weight;
                        }
                        // 杀组扣分
                        if (algoVotes[pred.killGroup] !== undefined) algoVotes[pred.killGroup] -= weight * 0.5;
                    } catch (_) {}
                }

                // ===== 综合评分 =====
                const scores = {};
                combos.forEach(c => {
                    // 各信号加权融合
                    let score = 0;
                    // 反重复偏置（权重最大，这是提升准确率的核心）
                    score += antiRepeat[c] * 2.0;
                    // 一阶马尔可夫
                    score += (transProb[c] - 0.25) * 1.5;
                    // 二阶马尔可夫
                    score += (markov2Prob[c] - 0.25) * 1.0;
                    // 遗漏回归
                    score += (missProb[c] - 0.5) * 0.8;
                    // 近期频率（冷热）
                    score += (freqProb[c] - 0.25) * 0.6;
                    // 算法投票
                    score += algoVotes[c] * 0.8;
                    scores[c] = score;
                });

                // ===== 排序 =====
                const sorted = combos.slice().sort((a, b) => scores[a] - scores[b]);
                // 结构保护：杀组只允许落在低概率形态（23.1%），理论命中 76.9%。
                // 数据信号只用于在两个低概率形态之间做无偏选择，不允许杀掉 26.9% 的高概率形态。
                const LOW = ['大单', '小双'];
                let kill = sorted[0];
                if (!LOW.includes(kill)) {
                    kill = scores['大单'] <= scores['小双'] ? '大单' : '小双';
                }
                // 推荐组合取剩余形态中得分最高的两个
                const remaining = combos.filter((c) => c !== kill).sort((a, b) => scores[b] - scores[a]);
                const top1 = remaining[0];
                const top2 = remaining[1];

                // ===== 置信度计算（封顶 77，不允许超过理论 76.9%）=====
                const scoreSpread = scores[sorted[3]] - scores[sorted[0]];
                const topAgreement = validAlgoPredictions.filter(p => 
                    p.pred.predictCombos.includes(top1) || p.pred.predictCombos.includes(top2)
                ).length;
                const agreementRate = validAlgoPredictions.length > 0 ? topAgreement / validAlgoPredictions.length : 0.5;
                const transConfidence = 1 - minTransProb; // 转移概率越低，杀组越可信
                const confidence = Math.min(77, Math.round(
                    (Math.min(1, scoreSpread / 2) * 40 + agreementRate * 35 + transConfidence * 25)
                ));

                return {
                    killGroup: kill,
                    predictCombos: [top1, top2],
                    confidence: Math.max(35, confidence),
                    structuralGuard: true,
                    theoreticalHit: 76.9,
                    scores: scores
                };
            },

            // ===== 低估回补算法 =====
            // 多时间框架频率差 + 遗漏比例，寻找相对低频的形态
            valueInvest(history) {
                if (!history || history.length < 10) return { killGroup: '--', predictCombos: ['--','--'], confidence: 0 };
                const combos = ['小单','小双','大单','大双'];
                const recent30 = history.slice(-30);
                const recent100 = history.slice(-100);
                const recent10 = history.slice(-10);  // V2: 多时间框架

                // 统计各组合的出现频率
                const freq100 = {};
                const freq30 = {};
                const freq10 = {};  // V2: 短期频率
                const missCount = {};
                combos.forEach(c => { freq100[c] = 0; freq30[c] = 0; freq10[c] = 0; missCount[c] = 0; });

                recent100.forEach(h => { if (freq100[h.combo] !== undefined) freq100[h.combo]++; });
                recent30.forEach(h => { if (freq30[h.combo] !== undefined) freq30[h.combo]++; });
                recent10.forEach(h => { if (freq10[h.combo] !== undefined) freq10[h.combo]++; });

                // 计算遗漏期数
                for (const c of combos) {
                    let miss = 0;
                    for (let i = history.length - 1; i >= 0; i--) {
                        if (history[i].combo === c) break;
                        miss++;
                    }
                    missCount[c] = miss;
                }

                // V2: 多时间框架价值评分
                const valueScores = {};
                const momentumScores = {};  // V2: 动量因子
                for (const c of combos) {
                    const longFreq = freq100[c] / Math.max(1, recent100.length);
                    const midFreq = freq30[c] / Math.max(1, recent30.length);
                    const shortFreq = freq10[c] / Math.max(1, recent10.length);
                    const missRatio = Math.min(1, missCount[c] / 20);

                    // 价值 = 被低估程度（长期频率 - 短期频率）+ 遗漏回归
                    const undervalued = Math.max(0, longFreq - shortFreq);

                    // V2: 动量因子（短期频率变化趋势）
                    momentumScores[c] = shortFreq - midFreq;

                    // V2: 加权综合评分
                    valueScores[c] = undervalued * 0.4 + missRatio * 0.25 + longFreq * 0.15
                        + Math.max(0, -momentumScores[c]) * 0.2;  // 负动量=即将反弹
                }

                // 按价值评分排序，选最高的两个作为推荐，最低的作为杀组
                const sorted = combos.slice().sort((a, b) => valueScores[b] - valueScores[a]);
                const kill = this._killGuard(sorted[3], valueScores);
                const guarded = this._combosWithGuard(kill, valueScores);
                const top1 = guarded[0];
                const top2 = guarded[1];

                const scoreSpread = valueScores[top1] - valueScores[kill];
                // 置信度封顶 77：杀组命中天花板 76.9%
                const momentumConfirm = Math.abs(momentumScores[top1]) < 0.1 ? 5 : 0;
                const confidence = Math.min(77, Math.round(50 + scoreSpread * 200 + momentumConfirm));

                return {
                    killGroup: kill,
                    predictCombos: [top1, top2],
                    confidence,
                    structuralGuard: true,
                    theoreticalHit: 76.9,
                    valueScores,
                    momentumScores  // V2: 返回动量数据
                };
            },

            // ===== 均值回归算法 =====
            // 多窗口 z-score 偏离度：出现过多→杀，出现过少→推荐
            meanReversion(history) {
                // v6：按形态真实理论概率做 z-score，而非均匀 0.25
                if (!history || history.length < 15) return { killGroup: '--', predictCombos: ['--','--'], confidence: 0 };
                const combos = CONFIG.COMBOS.slice();
                const theo = CONFIG.THEORETICAL_P || { '大单': 0.231, '大双': 0.269, '小单': 0.269, '小双': 0.231 };

                const windows = [
                    { size: Math.min(12, history.length), weight: 0.35 },
                    { size: Math.min(24, history.length), weight: 0.40 },
                    { size: Math.min(60, history.length), weight: 0.25 }
                ];

                const deviations = {};
                combos.forEach(c => deviations[c] = 0);

                for (const w of windows) {
                    if (w.size < 6) continue;
                    const recent = history.slice(-w.size);
                    const freq = {};
                    combos.forEach(c => freq[c] = 0);
                    recent.forEach(h => { if (freq[h.combo] !== undefined) freq[h.combo]++; });

                    for (const c of combos) {
                        const p = theo[c] || 0.25;
                        const observed = freq[c] / w.size;
                        // 二项比例 z-score，分母用理论方差更稳
                        const se = Math.sqrt(Math.max(1e-9, p * (1 - p) / w.size));
                        const z = (observed - p) / se;
                        deviations[c] += z * w.weight;
                    }
                }

                // 正偏离（过热）优先杀；经结构保护限制在低概率对
                const sorted = combos.slice().sort((a, b) => deviations[b] - deviations[a]);
                const kill = this._killGuard(sorted[0], deviations);
                const guarded = this._combosWithGuard(kill, Object.fromEntries(
                    combos.map(c => [c, -deviations[c]]) // 推荐偏向冷形态
                ));
                const top1 = guarded[0];
                const top2 = guarded[1];

                const maxDev = Math.abs(deviations[kill] || 0);
                const confidence = Math.min(80, Math.max(55, Math.round(58 + maxDev * 8)));

                return {
                    killGroup: kill,
                    predictCombos: [top1, top2],
                    confidence,
                    structuralGuard: true,
                    theoreticalHit: 76.9,
                    deviations
                };
            },

            // ============================================================
            // ========== 追0和27 专用算法 (chase_0_27) ====================
            // 纯特码预测：只预测和值0(0+0+0)与27(9+9+9)的回补
            // 思路：极值遗漏追踪 + 回补压力 + 多周期回补概率
            // 输出：0和27各自的遗漏期数、回补压力、2/5/10期回补概率
            // 同时也返回杀组预测（兼容现有框架），但核心是特码追踪
            // ============================================================
            chaseZeroTwentySeven(history) {
                if (!history || history.length < 10) return {
                    killGroup: '--', predictCombos: ['--','--'], confidence: 0,
                    chase027: null
                };

                const len = history.length;
                const sums = history.map(h => h.sum);

                // 1. 极值和值遗漏追踪
                let miss0 = len, miss27 = len;
                for (let i = len - 1; i >= 0; i--) {
                    if (miss0 === len && sums[i] === 0) miss0 = len - 1 - i;
                    if (miss27 === len && sums[i] === 27) miss27 = len - 1 - i;
                    if (miss0 < len && miss27 < len) break;
                }

                // 2. 边界区域统计
                const lowerRatio = sums.filter(s => s <= 3).length / len;
                const upperRatio = sums.filter(s => s >= 24).length / len;

                let lowerBoundMiss = len, upperBoundMiss = len;
                for (let i = len - 1; i >= 0; i--) {
                    if (lowerBoundMiss === len && sums[i] <= 3) lowerBoundMiss = len - 1 - i;
                    if (upperBoundMiss === len && sums[i] >= 24) upperBoundMiss = len - 1 - i;
                    if (lowerBoundMiss < len && upperBoundMiss < len) break;
                }

                // 3. 回补压力评分
                // V3算法升级：动态极端周期，基于历史实际出现频率
                const sumCount0 = sums.filter(s => s === 0).length;
                const sumCount27 = sums.filter(s => s === 27).length;
                // v7.1：主通道用精确理论 p=0.001；经验率仅作参考，不抬高「回补已到」的误导感
                const pTheo = CONFIG.EXTREME_P || 0.001;
                const dynProb0 = (sumCount0 + pTheo * 20) / (len + 20);   // 强先验拉回理论
                const dynProb27 = (sumCount27 + pTheo * 20) / (len + 20);
                const p0 = pTheo;   // 下一期概率恒为理论值（独立随机）
                const p27 = pTheo;
                const dynCycle0 = Math.round(1 / Math.max(1e-6, dynProb0));
                const dynCycle27 = Math.round(1 / Math.max(1e-6, dynProb27));
                // 压力仅描述「遗漏相对期望周期」的比例，不是中奖概率
                const pressure0 = Math.min(1, miss0 / Math.max(200, 1 / pTheo * 0.3));
                const pressure27 = Math.min(1, miss27 / Math.max(200, 1 / pTheo * 0.3));
                const totalPressure = (pressure0 + pressure27) / 2;

                // 几何分布：未来 k 期内至少开出一次的概率（理论 p，与已遗漏无关）
                const prob0_2 = 1 - Math.pow(1 - p0, 2);
                const prob0_5 = 1 - Math.pow(1 - p0, 5);
                const prob0_10 = 1 - Math.pow(1 - p0, 10);
                const prob27_2 = 1 - Math.pow(1 - p27, 2);
                const prob27_5 = 1 - Math.pow(1 - p27, 5);
                const prob27_10 = 1 - Math.pow(1 - p27, 10);

                // 5. 近30期大小分布（用于兼容杀组输出）
                const recent30 = sums.slice(-30);
                const bigRatio30 = recent30.filter(s => s >= 14).length / recent30.length;
                const oddRatio30 = recent30.filter(s => s % 2 === 1).length / recent30.length;

                // 6. 极值预警等级
                const extremeMaxMiss = Math.max(miss0, miss27);
                let extremeAlert = 'normal';
                if (extremeMaxMiss >= 500) extremeAlert = 'critical';
                else if (extremeMaxMiss >= 300) extremeAlert = 'high';
                else if (extremeMaxMiss >= 150) extremeAlert = 'medium';

                // 7. 推荐特码（核心：追0还是追27，哪个遗漏更久追哪个）
                let targetNum, targetPressure;
                if (miss0 >= miss27) {
                    targetNum = 0;
                    targetPressure = pressure0;
                } else {
                    targetNum = 27;
                    targetPressure = pressure27;
                }

                // 8. 不输出“置信度”：极值遗漏不改变下一期 0.1% 的理论概率，
                // 用回补压力换算百分比会误导，交给 UI 以历史遗漏的形式展示。
                const confidence = null;

                // 9. 兼容杀组输出（根据极值方向推断）
                // 0属于小双，27属于大单
                let recCombo, kill;
                const opposite = { "小单":"大双", "小双":"大单", "大单":"小双", "大双":"小单" };
                if (targetNum === 0) {
                    recCombo = '小双';  // 0是小+双
                } else {
                    recCombo = '大单';  // 27是大+单
                }
                kill = opposite[recCombo] || '大双';
                const predictCombos = Utils.getPredictFromKill(kill);

                return {
                    // 兼容杀组框架
                    killGroup: kill,
                    predictCombos: predictCombos,
                    confidence,
                    // 追0和27核心特码数据
                    chase027: {
                        // 0号数据
                        miss0,
                        pressure0: Math.round(pressure0 * 100),
                        prob0_2: +(prob0_2 * 100).toFixed(2),
                        prob0_5: +(prob0_5 * 100).toFixed(2),
                        prob0_10: +(prob0_10 * 100).toFixed(2),
                        // 27号数据
                        miss27,
                        pressure27: Math.round(pressure27 * 100),
                        prob27_2: +(prob27_2 * 100).toFixed(2),
                        prob27_5: +(prob27_5 * 100).toFixed(2),
                        prob27_10: +(prob27_10 * 100).toFixed(2),
                        // 综合
                        totalPressure: Math.round(totalPressure * 100),
                        extremeMaxMiss,
                        extremeMinMiss: Math.min(miss0, miss27),
                        extremeAlert,
                        targetNum,          // 主推特码号码
                        targetPressure: Math.round(targetPressure * 100),
                        lowerRatio: +(lowerRatio * 100).toFixed(1),
                        upperRatio: +(upperRatio * 100).toFixed(1),
                        lowerBoundMiss,
                        upperBoundMiss,
                        bigRatio30: +(bigRatio30 * 100).toFixed(1),
                        recCombo,  // 兼容用
                        // V3: 边界区联动警告（和值1~3高活跃→压制0，和值24~26高活跃→压制27）
                        boundaryWarn0: lowerRatio > 0.12,
                        boundaryWarn27: upperRatio > 0.12
                    }
                };
            },

            // ============================================================
            // 辅助方法：为回测构建单个因子函数
            // ============================================================
            _buildSingleFactor(factorName, history) {
                if (!history || history.length < 10) return null;
                const combos = ['小单','小双','大单','大双'];
                const n = history.length;
                const last = history[n - 1];
                const lastCombo = last.combo;
                const combosHistory = history.map(d => d.combo);
                const sums = history.map(d => d.sum);
                const recent10 = history.slice(-10);
                const recent20 = history.slice(-20);
                const recent30 = history.slice(-30);

                if (factorName === 'freq') {
                    const f10 = {}, f20 = {}, f30 = {};
                    combos.forEach(c => { f10[c] = 0; f20[c] = 0; f30[c] = 0; });
                    recent10.forEach(d => { if (f10[d.combo] !== undefined) f10[d.combo]++; });
                    recent20.forEach(d => { if (f20[d.combo] !== undefined) f20[d.combo]++; });
                    recent30.forEach(d => { if (f30[d.combo] !== undefined) f30[d.combo]++; });
                    return (c) => ((f10[c]+1)/14)*0.5 + ((f20[c]+1)/24)*0.3 + ((f30[c]+1)/34)*0.2;
                }
                if (factorName === 'markov') {
                    // V3.3修复: 多阶马尔可夫回测（与预测函数一致）
                    const t1 = {};
                    for (let i = 0; i < n - 1; i++) {
                        if (!t1[combosHistory[i]]) t1[combosHistory[i]] = {};
                        t1[combosHistory[i]][combosHistory[i+1]] = (t1[combosHistory[i]][combosHistory[i+1]] || 0) + 1;
                    }
                    const t2 = {};
                    for (let i = 0; i < n - 2; i++) {
                        const key = combosHistory[i] + ',' + combosHistory[i+1];
                        if (!t2[key]) t2[key] = {};
                        t2[key][combosHistory[i+2]] = (t2[key][combosHistory[i+2]] || 0) + 1;
                    }
                    const t3 = {};
                    for (let i = 0; i < n - 3; i++) {
                        const key = combosHistory[i] + ',' + combosHistory[i+1] + ',' + combosHistory[i+2];
                        if (!t3[key]) t3[key] = {};
                        t3[key][combosHistory[i+3]] = (t3[key][combosHistory[i+3]] || 0) + 1;
                    }
                    const prevC = history[n-2] ? history[n-2].combo : lastCombo;
                    const prev2C = history[n-3] ? history[n-3].combo : prevC;
                    const key2 = prevC + ',' + lastCombo;
                    const key3 = prev2C + ',' + prevC + ',' + lastCombo;
                    const t2T = t2[key2] ? Object.values(t2[key2]).reduce((a,b)=>a+b,0) : 0;
                    const t3T = t3[key3] ? Object.values(t3[key3]).reduce((a,b)=>a+b,0) : 0;
                    return (c) => {
                        const v1 = t1[lastCombo] ? ((t1[lastCombo][c]||0)+0.5)/(Object.values(t1[lastCombo]).reduce((a,b)=>a+b,0)+2) : 0.25;
                        const v2 = t2[key2] ? ((t2[key2][c]||0)+0.5)/(t2T+2) : 0.25;
                        const v3 = t3[key3] ? ((t3[key3][c]||0)+0.5)/(t3T+2) : 0.25;
                        const w1 = 0.5, w2 = t2T >= 3 ? 0.3 : 0.25, w3 = t3T >= 3 ? 0.2 : 0.0;
                        const ws = w1 + w2 + w3;
                        return (v1*w1 + v2*w2 + v3*w3) / ws;
                    };
                }
                if (factorName === 'miss') {
                    const miss = {};
                    combos.forEach(c => {
                        let idx = n - 1;
                        while (idx >= 0 && combosHistory[idx] !== c) idx--;
                        miss[c] = n - 1 - idx;
                    });
                    const avgGap = {};
                    combos.forEach(c => {
                        const gaps = [];
                        let ls = -1;
                        for (let i = 0; i < n; i++) {
                            if (combosHistory[i] === c) { if (ls >= 0) gaps.push(i - ls); ls = i; }
                        }
                        avgGap[c] = gaps.length > 0 ? gaps.reduce((a,b)=>a+b,0)/gaps.length : 4;
                    });
                    return (c) => 0.25 + (1 - Math.exp(-(miss[c]/avgGap[c])*0.8)) * 0.5;
                }
                if (factorName === 'trend') {
                    const avg10 = recent10.reduce((a,b)=>a+b.sum,0)/10;
                    const avg20 = recent20.reduce((a,b)=>a+b.sum,0)/20;
                    const td = avg10 - avg20;
                    let bm = 0;
                    for (let i = n-10; i < n; i++) { if (i>=0 && combosHistory[i].startsWith('大')) bm++; }
                    return (c) => {
                        const isBig = c.startsWith('大'), isOdd = c.endsWith('单');
                        let s = 0.25;
                        if (td > 1) s = isBig ? 0.35 : 0.15;
                        else if (td < -1) s = isBig ? 0.15 : 0.35;
                        if (bm > 7) s = isBig ? s*1.4 : s*0.6;
                        else if (bm < 3) s = isBig ? s*0.6 : s*1.4;
                        return Math.min(0.55, Math.max(0.05, s));
                    };
                }
                if (factorName === 'antiRepeat') {
                    let rc = 0, tt = 0;
                    for (let i = 1; i < n; i++) { tt++; if (combosHistory[i]===combosHistory[i-1]) rc++; }
                    const rr = tt > 0 ? rc/tt : 0.25;
                    return (c) => {
                        let st = 0;
                        for (let i = n-1; i >= 0 && combosHistory[i]===c; i--) st++;
                        return Math.max(0.05, 0.25 - st * 0.08 * Math.max(0.5, 0.25/Math.max(0.05,rr)));
                    };
                }
                if (factorName === 'pattern') {
                    const last3 = combosHistory.slice(-3).join(',');
                    const matches = [];
                    for (let i = 0; i < n - 4; i++) {
                        if (combosHistory.slice(i, i+3).join(',') === last3) matches.push(combosHistory[i+3]);
                    }
                    return (c) => matches.length === 0 ? 0.25 : matches.filter(s=>s===c).length/matches.length;
                }
                if (factorName === 'periodicity') {
                    return (c) => {
                        const pos = [];
                        for (let i = 0; i < n; i++) { if (combosHistory[i]===c) pos.push(i); }
                        if (pos.length < 3) return 0.25;
                        const intervals = [];
                        for (let i = 1; i < pos.length; i++) intervals.push(pos[i]-pos[i-1]);
                        const ag = intervals.reduce((a,b)=>a+b,0)/intervals.length;
                        const v = intervals.reduce((a,b)=>a+(b-ag)*(b-ag),0)/intervals.length;
                        const cv = Math.sqrt(v)/ag;
                        const exp = pos[pos.length-1]+ag;
                        const d = Math.abs(n-exp);
                        return 0.25 + Math.max(0,1-cv)*Math.max(0,1-d/ag)*0.4;
                    };
                }
                if (factorName === 'entropy') {
                    const f30 = {};
                    combos.forEach(c => f30[c] = 0);
                    recent30.forEach(d => { if (f30[d.combo] !== undefined) f30[d.combo]++; });
                    let ent = 0;
                    combos.forEach(c => { const p = f30[c]/30; if (p>0) ent -= p*Math.log2(p); });
                    const pred = 1 - ent/2.0;
                    return (c) => 0.25 + ((f30[c]+1)/34 - 0.25) * pred * 1.5;
                }
                return null;
            },

            // ============================================================
            // ========== 多维加权综合评分算法 V2 (multi_dim_score) ============
            // 算法类型：多维加权综合评分预测算法（增强版）
            // 核心公式：Score(c) = Σ wi × Fi(c)
            // 8因子：贝叶斯频率 + 多阶马尔可夫 + 指数遗漏 + 趋势动量
            //        + 条件反重复 + 变长模式 + 周期分析 + 信息熵
            // 输出格式：推荐1推荐2防防组合 XX/XX/XX/XX 状态 组号
            // ============================================================
            predictMultiDimScore(history) {
                if (!history || history.length < 15) {
                    return {
                        killGroup: '--', predictCombos: ['--','--'], confidence: 0,
                        multiDim: null
                    };
                }

                const combos = ['小单','小双','大单','大双'];
                const n = history.length;
                const last = history[n - 1];
                const lastCombo = last.combo;
                const combosHistory = history.map(d => d.combo);
                const sums = history.map(d => d.sum);
                const recent10 = history.slice(-10);
                const recent20 = history.slice(-20);
                const recent30 = history.slice(-30);

                // ===== 因子1：Dirichlet-理论锚定贝叶斯频率 =====
                // 先验 = 理论概率 × 强度，后验均值 = (α + count) / (α0 + n)
                // 比均匀 Beta 更诚实：大双/小单先验更高，避免把理论劣势形态抬高
                const theoP = CONFIG.THEORETICAL_P || { '大单': 0.231, '大双': 0.269, '小单': 0.269, '小双': 0.231 };
                const alpha0 = CONFIG.DIRICHLET_STRENGTH || 12;
                const freq10 = {}, freq20 = {}, freq30 = {};
                combos.forEach(c => { freq10[c] = 0; freq20[c] = 0; freq30[c] = 0; });
                recent10.forEach(d => { if (freq10[d.combo] !== undefined) freq10[d.combo]++; });
                recent20.forEach(d => { if (freq20[d.combo] !== undefined) freq20[d.combo]++; });
                recent30.forEach(d => { if (freq30[d.combo] !== undefined) freq30[d.combo]++; });
                const postMean = (cnt, n, c) => {
                    const a = (theoP[c] || 0.25) * alpha0;
                    return (a + cnt) / (alpha0 + n);
                };
                const F_freq = (c) => {
                    const f10 = postMean(freq10[c], recent10.length, c);
                    const f20 = postMean(freq20[c], recent20.length, c);
                    const f30 = postMean(freq30[c], recent30.length, c);
                    // 短窗更敏感，长窗锚定
                    return f10 * 0.45 + f20 * 0.30 + f30 * 0.25;
                };

                // ===== 因子2：多阶马尔可夫 (1/2/3阶自适应混合) =====
                const trans1 = {};
                for (let i = 0; i < n - 1; i++) {
                    const from = combosHistory[i], to = combosHistory[i+1];
                    if (!trans1[from]) trans1[from] = {};
                    trans1[from][to] = (trans1[from][to] || 0) + 1;
                }
                const F_markov1 = (c) => {
                    if (trans1[lastCombo]) {
                        const total = Object.values(trans1[lastCombo]).reduce((a,b)=>a+b, 0);
                        return ((trans1[lastCombo][c] || 0) + 0.5) / (total + 2);
                    }
                    return 0.25;
                };
                const trans2 = {};
                for (let i = 0; i < n - 2; i++) {
                    const key = combosHistory[i] + ',' + combosHistory[i+1];
                    const to = combosHistory[i+2];
                    if (!trans2[key]) trans2[key] = {};
                    trans2[key][to] = (trans2[key][to] || 0) + 1;
                }
                const prevCombo = history[n-2] ? history[n-2].combo : lastCombo;
                const key2 = prevCombo + ',' + lastCombo;
                const t2Total = trans2[key2] ? Object.values(trans2[key2]).reduce((a,b)=>a+b, 0) : 0;
                const F_markov2 = (c) => {
                    if (trans2[key2]) {
                        return ((trans2[key2][c] || 0) + 0.5) / (t2Total + 2);
                    }
                    return 0.25;
                };
                // 三阶马尔可夫
                const trans3 = {};
                for (let i = 0; i < n - 3; i++) {
                    const key = combosHistory[i] + ',' + combosHistory[i+1] + ',' + combosHistory[i+2];
                    const to = combosHistory[i+3];
                    if (!trans3[key]) trans3[key] = {};
                    trans3[key][to] = (trans3[key][to] || 0) + 1;
                }
                const prev2Combo = history[n-3] ? history[n-3].combo : prevCombo;
                const key3 = prev2Combo + ',' + prevCombo + ',' + lastCombo;
                const t3Total = trans3[key3] ? Object.values(trans3[key3]).reduce((a,b)=>a+b, 0) : 0;
                const F_markov3 = (c) => {
                    if (trans3[key3]) {
                        return ((trans3[key3][c] || 0) + 0.5) / (t3Total + 2);
                    }
                    return 0.25;
                };
                // 自适应混合：样本量越大，高阶权重越高
                const w1 = 0.5, w2 = t2Total >= 3 ? 0.3 : 0.25, w3 = t3Total >= 3 ? 0.2 : 0.0;
                const wSum = w1 + w2 + w3;
                const F_markov = (c) => (F_markov1(c) * w1 + F_markov2(c) * w2 + F_markov3(c) * w3) / wSum;

                // ===== 因子3：指数遗漏回归 =====
                const miss = {};
                combos.forEach(c => {
                    let idx = n - 1;
                    while (idx >= 0 && combosHistory[idx] !== c) idx--;
                    miss[c] = n - 1 - idx;
                });
                // 统计历史平均遗漏间隔
                const avgGap = {};
                combos.forEach(c => {
                    const gaps = [];
                    let lastSeen = -1;
                    for (let i = 0; i < n; i++) {
                        if (combosHistory[i] === c) {
                            if (lastSeen >= 0) gaps.push(i - lastSeen);
                            lastSeen = i;
                        }
                    }
                    avgGap[c] = gaps.length > 0 ? gaps.reduce((a,b)=>a+b,0) / gaps.length : 4;
                });
                const F_miss = (c) => {
                    const m = miss[c];
                    const ag = avgGap[c];
                    // 指数衰减：遗漏越接近/超过平均间隔，回补概率越高
                    const ratio = m / ag;
                    return 0.25 + (1 - Math.exp(-ratio * 0.8)) * 0.5;
                };

                // ===== 因子4：趋势动量 (RSI增强) =====
                const recentAvg10 = recent10.reduce((a,b)=>a+b.sum, 0) / 10;
                const recentAvg20 = recent20.reduce((a,b)=>a+b.sum, 0) / 20;
                const trendDir = recentAvg10 - recentAvg20;
                // RSI-like: 计算大小变化动能
                let bigMomentum = 0, smallMomentum = 0;
                for (let i = n - 10; i < n; i++) {
                    if (i < 0) continue;
                    if (combosHistory[i].startsWith('大')) bigMomentum++;
                    else smallMomentum++;
                }
                const F_trend = (c) => {
                    const isBig = c.startsWith('大');
                    const isOdd = c.endsWith('单');
                    let score = 0.25;
                    // 趋势方向
                    if (trendDir > 1) score = isBig ? 0.35 : 0.15;
                    else if (trendDir < -1) score = isBig ? 0.15 : 0.35;
                    // RSI动量
                    if (bigMomentum > 7) score = isBig ? score * 1.4 : score * 0.6;
                    else if (smallMomentum > 7) score = isBig ? score * 0.6 : score * 1.4;
                    // 连续趋势
                    if (n >= 3 && sums[n-1] > sums[n-2] && sums[n-2] > sums[n-3]) {
                        score = isBig ? score * 1.25 : score * 0.75;
                    } else if (n >= 3 && sums[n-1] < sums[n-2] && sums[n-2] < sums[n-3]) {
                        score = isBig ? score * 0.75 : score * 1.25;
                    }
                    // 奇偶趋势
                    const oddRatio10 = recent10.filter(d => Math.abs(d.sum) % 2 === 1).length / 10;
                    if (oddRatio10 > 0.6) score = isOdd ? score * 0.8 : score * 1.2;
                    else if (oddRatio10 < 0.4) score = isOdd ? score * 1.2 : score * 0.8;
                    return Math.min(0.55, Math.max(0.05, score));
                };

                // ===== 因子5：条件反重复偏置 =====
                let repeatCount = 0, totalTrans = 0;
                for (let i = 1; i < n; i++) {
                    totalTrans++;
                    if (combosHistory[i] === combosHistory[i-1]) repeatCount++;
                }
                const repeatRate = totalTrans > 0 ? repeatCount / totalTrans : 0.25;
                // 条件重复概率：给定连续streak次，下一次重复的概率
                const streakStats = {};
                for (let i = 1; i < n; i++) {
                    let s = 0;
                    for (let j = i - 1; j >= 0 && combosHistory[j] === combosHistory[i-1]; j--) s++;
                    if (!streakStats[s]) streakStats[s] = { repeat: 0, total: 0 };
                    streakStats[s].total++;
                    if (combosHistory[i] === combosHistory[i-1]) streakStats[s].repeat++;
                }
                const F_antiRepeat = (c) => {
                    let streak = 0;
                    for (let i = n - 1; i >= 0 && combosHistory[i] === c; i--) streak++;
                    // 使用条件概率：P(repeat | streak)
                    const stat = streakStats[streak];
                    if (stat && stat.total >= 2) {
                        const condRepeatP = stat.repeat / stat.total;
                        return Math.max(0.05, 1 - condRepeatP) * 0.25 + 0.05;
                    }
                    // 回退：用全局重复率
                    return Math.max(0.05, 0.25 - streak * 0.08 * Math.max(0.5, 0.25 / Math.max(0.05, repeatRate)));
                };

                // ===== 因子6：变长模式匹配 (2-5长度加权) =====
                const F_pattern = (c) => {
                    let totalScore = 0, totalWeight = 0;
                    for (let plen = 2; plen <= 5; plen++) {
                        if (n < plen + 1) continue;
                        const pattern = combosHistory.slice(-plen).join(',');
                        const matches = [];
                        for (let i = 0; i < n - plen; i++) {
                            if (combosHistory.slice(i, i+plen).join(',') === pattern) {
                                matches.push(combosHistory[i+plen]);
                            }
                        }
                        if (matches.length > 0) {
                            const hitRate = matches.filter(s => s === c).length / matches.length;
                            // 更长的模式匹配权重更高（更具体），但需要足够样本
                            const w = matches.length >= 2 ? plen * matches.length : 0;
                            totalScore += hitRate * w;
                            totalWeight += w;
                        }
                    }
                    if (totalWeight === 0) return 0.25;
                    return totalScore / totalWeight;
                };

                // ===== 因子7：周期性分析 =====
                // 检测组合的周期性出现模式
                const F_periodicity = (c) => {
                    const positions = [];
                    for (let i = 0; i < n; i++) {
                        if (combosHistory[i] === c) positions.push(i);
                    }
                    if (positions.length < 3) return 0.25;
                    // 计算间隔的标准差（低标准差=强周期性）
                    const intervals = [];
                    for (let i = 1; i < positions.length; i++) {
                        intervals.push(positions[i] - positions[i-1]);
                    }
                    const avgInterval = intervals.reduce((a,b)=>a+b,0) / intervals.length;
                    const variance = intervals.reduce((a,b)=>a+(b-avgInterval)*(b-avgInterval),0) / intervals.length;
                    const cv = Math.sqrt(variance) / avgInterval; // 变异系数
                    // 当前遗漏
                    const currentMiss = n - 1 - positions[positions.length - 1];
                    // 如果接近周期点，概率提升
                    const expectedNext = positions[positions.length - 1] + avgInterval;
                    const distToExpected = Math.abs(n - expectedNext);
                    const periodicityStrength = Math.max(0, 1 - cv); // 周期性强度
                    const proximityBonus = Math.max(0, 1 - distToExpected / avgInterval);
                    return 0.25 + periodicityStrength * proximityBonus * 0.4;
                };

                // ===== 因子8：信息熵加权 =====
                // 计算近期的信息熵，判断可预测性
                const entropyFreq = {};
                combos.forEach(c => entropyFreq[c] = 0);
                recent30.forEach(d => { if (entropyFreq[d.combo] !== undefined) entropyFreq[d.combo]++; });
                let entropy = 0;
                combos.forEach(c => {
                    const p = entropyFreq[c] / 30;
                    if (p > 0) entropy -= p * Math.log2(p);
                });
                const maxEntropy = 2.0; // log2(4)
                const predictability = 1 - entropy / maxEntropy; // 0=完全随机, 1=完全确定
                // 熵本身不直接预测组合，而是作为全局调制因子
                // 但我们用它来检测"热"组合（低熵时频率集中）
                const F_entropy = (c) => {
                    const p = (entropyFreq[c] + 1) / 34; // 平滑
                    // 低熵时（可预测），高频组合概率更高
                    // 高熵时（随机），回归均匀
                    return 0.25 + (p - 0.25) * predictability * 1.5;
                };

                // ===== 真实因子级回测 + EMA动态权重 =====
                const factorFns = {
                    freq: F_freq, markov: F_markov, miss: F_miss, trend: F_trend,
                    antiRepeat: F_antiRepeat, pattern: F_pattern,
                    periodicity: F_periodicity, entropy: F_entropy
                };
                const factorNames = Object.keys(factorFns);
                const baseWeights = {
                    freq: 0.12, markov: 0.22, miss: 0.15, trend: 0.12,
                    antiRepeat: 0.12, pattern: 0.12, periodicity: 0.08, entropy: 0.07
                };

                // 对每个因子进行真实回测
                const backtestWindow = Math.min(40, n - 5);
                const factorHitRates = {};
                for (const fName of factorNames) {
                    let hits = 0, total = 0;
                    for (let i = 0; i < backtestWindow; i++) {
                        const endIdx = n - backtestWindow + i;
                        if (endIdx < 15) continue;
                        const testHistory = history.slice(0, endIdx);
                        const actualNext = history[endIdx];
                        // 用该因子对testHistory做预测
                        const testCombos = combos.slice();
                        let bestCombo = testCombos[0], bestVal = -Infinity;
                        // 重新构建该因子在testHistory上的函数
                        const testFn = this._buildSingleFactor(fName, testHistory);
                        if (!testFn) continue;
                        testCombos.forEach(c => {
                            const v = testFn(c);
                            if (v > bestVal) { bestVal = v; bestCombo = c; }
                        });
                        // 杀组预测 = 最低分的组合
                        let worstCombo = testCombos[0], worstVal = Infinity;
                        testCombos.forEach(c => {
                            const v = testFn(c);
                            if (v < worstVal) { worstVal = v; worstCombo = c; }
                        });
                        // 命中 = 杀组不等于实际结果
                        if (worstCombo !== actualNext.combo) hits++;
                        total++;
                    }
                    factorHitRates[fName] = total > 0 ? hits / total : 0.75;
                }

                // EMA加权：基础权重 × (近期命中率 / 0.75)
                const dynWeights = {};
                for (const fName of factorNames) {
                    const hitRate = factorHitRates[fName];
                    const performanceRatio = Math.max(0.3, Math.min(2.0, hitRate / 0.75));
                    dynWeights[fName] = baseWeights[fName] * performanceRatio;
                }
                // 归一化
                const weightSum = Object.values(dynWeights).reduce((a,b)=>a+b, 0);
                factorNames.forEach(f => dynWeights[f] /= weightSum);

                // ===== 综合评分 =====
                const rawScores = {};
                combos.forEach(c => {
                    let score = 0;
                    for (const fName of factorNames) {
                        score += factorFns[fName](c) * dynWeights[fName];
                    }
                    rawScores[c] = score;
                });

                // ===== 多策略共识杀组 =====
                // 策略1：综合评分最低
                const sorted = combos.slice().sort((a, b) => rawScores[b] - rawScores[a]);
                let rec1 = sorted[0];
                let rec2 = sorted[1];
                let remaining = sorted[2];
                const scoreWorst = sorted[3];

                // 策略2：因子投票杀组（每个因子投最差组合）
                const killVotes = {};
                combos.forEach(c => killVotes[c] = 0);
                factorNames.forEach(f => {
                    let worst = combos[0], worstVal = Infinity;
                    combos.forEach(c => {
                        const v = factorFns[f](c);
                        if (v < worstVal) { worstVal = v; worst = c; }
                    });
                    killVotes[worst] += dynWeights[f]; // 加权投票
                });

                // 策略3：反重复杀组（连续出现次数最多的组合更可能被杀）
                let streakKill = combos[0], maxStreak = 0;
                combos.forEach(c => {
                    let st = 0;
                    for (let i = n - 1; i >= 0 && combosHistory[i] === c; i--) st++;
                    if (st > maxStreak) { maxStreak = st; streakKill = c; }
                });

                // 最终杀组：综合投票 + 评分最低 + 连续惩罚
                let def = scoreWorst;
                // 如果因子投票共识与评分最低一致，直接确定
                const voteWorst = combos.slice().sort((a,b) => killVotes[b] - killVotes[a])[0];
                if (voteWorst === scoreWorst) {
                    def = scoreWorst;
                } else {
                    // 不一致时，加权决策：评分差 × 0.4 + 投票差 × 0.4 + 连续惩罚 × 0.2
                    const scoreDiff = rawScores[voteWorst] - rawScores[scoreWorst];
                    const voteDiff = killVotes[voteWorst] - killVotes[scoreWorst];
                    const streakBonus = (streakKill === voteWorst ? 0.1 : (streakKill === scoreWorst ? -0.1 : 0));
                    if (scoreDiff + voteDiff + streakBonus > 0) {
                        def = voteWorst;
                    }
                }

                // ===== V3.3新增：热频杀组覆盖 =====
                // 当某组合在近10期出现4次以上（明显过热），直接杀它
                const hotFreq = {};
                combos.forEach(c => hotFreq[c] = 0);
                recent10.forEach(d => { if (hotFreq[d.combo] !== undefined) hotFreq[d.combo]++; });
                const hotCombo = combos.slice().sort((a,b) => hotFreq[b] - hotFreq[a])[0];
                if (hotFreq[hotCombo] >= 4 && hotCombo !== def) {
                    // 验证：热频杀组在近期的准确率
                    let hotHits = 0, hotTotal = 0;
                    for (let i = 0; i < Math.min(10, n - 15); i++) {
                        const endIdx = n - 10 + i;
                        if (endIdx < 15) continue;
                        const testR10 = history.slice(endIdx - 10, endIdx);
                        const tf = {};
                        combos.forEach(c => tf[c] = 0);
                        testR10.forEach(d => { if (tf[d.combo] !== undefined) tf[d.combo]++; });
                        const testHot = combos.slice().sort((a,b) => tf[b] - tf[a])[0];
                        if (tf[testHot] >= 4) {
                            if (testHot !== history[endIdx].combo) hotHits++;
                            hotTotal++;
                        }
                    }
                    if (hotTotal > 0) {
                        const hotRate = hotHits / hotTotal;
                        // 只有当热频杀组明显更好时才覆盖
                        if (hotRate > 0.80) {
                            def = hotCombo;
                        }
                    }
                }

                // ===== 安全网：算法明显失效时回退到均值回归策略 =====
                const avgHitRateRaw = factorNames.reduce((a,f) => a + factorHitRates[f], 0) / factorNames.length;
                if (avgHitRateRaw < 0.72) {
                    const recentFreq = {};
                    combos.forEach(c => recentFreq[c] = 0);
                    recent10.forEach(d => { if (recentFreq[d.combo] !== undefined) recentFreq[d.combo]++; });
                    const mrKill = combos.slice().sort((a,b) => recentFreq[b] - recentFreq[a])[0];
                    if (mrKill !== def) {
                        let mrHits = 0, mrTotal = 0;
                        for (let i = 0; i < Math.min(30, n - 15); i++) {
                            const endIdx = n - 30 + i;
                            if (endIdx < 15) continue;
                            const testRecent = history.slice(endIdx - 10, endIdx);
                            const tf = {};
                            combos.forEach(c => tf[c] = 0);
                            testRecent.forEach(d => { if (tf[d.combo] !== undefined) tf[d.combo]++; });
                            const tk = combos.slice().sort((a,b) => tf[b] - tf[a])[0];
                            if (tk !== history[endIdx].combo) mrHits++;
                            mrTotal++;
                        }
                        const mrRate = mrTotal > 0 ? mrHits / mrTotal : 0.75;
                        if (mrRate > avgHitRateRaw + 0.05) {
                            def = mrKill;
                            const otherCombos = combos.filter(c => c !== def).sort((a,b) => rawScores[b] - rawScores[a]);
                            rec1 = otherCombos[0];
                            rec2 = otherCombos[1];
                            remaining = otherCombos[2];
                        }
                    }
                }

                // ===== 四码分值（缩放到 09-21 范围） =====
                const allScores = [rawScores[rec1], rawScores[rec2], rawScores[def], rawScores[remaining]];
                const minS = Math.min(...allScores);
                const maxS = Math.max(...allScores);
                const range = maxS - minS || 1;
                const scaleScore = (s) => {
                    const normalized = (s - minS) / range;
                    return Math.round(9 + normalized * 12);
                };
                const score1 = scaleScore(rawScores[rec1]);
                const score2 = scaleScore(rawScores[rec2]);
                const score3 = scaleScore(rawScores[def]);
                const score4 = scaleScore(rawScores[remaining]);

                // ===== 增强置信度 =====
                const scoreSpread = rawScores[rec1] - rawScores[def];
                // 因子共识率
                const consensusRate = factorNames.filter(f => {
                    let best = combos[0], bestVal = -Infinity;
                    combos.forEach(c => { if (factorFns[f](c) > bestVal) { bestVal = factorFns[f](c); best = c; } });
                    return best === rec1 || best === rec2;
                }).length / factorNames.length;
                // 回测平均命中率
                const avgHitRate = factorNames.reduce((a,f) => a + factorHitRates[f], 0) / factorNames.length;
                // 可预测性
                const conf = Math.min(99, Math.round(
                    Math.min(1, scoreSpread / 0.12) * 30 +
                    consensusRate * 30 +
                    avgHitRate * 25 +
                    predictability * 15
                ));
                const confidence = conf;
                const status = confidence >= 80 ? '🔴满' : confidence >= 60 ? '🟡中' : '⚠️低';

                // ===== 组号预测 =====
                // v7.5：用均值作为组号计算的中性基准。
                
                const predSum = Math.round(sums.reduce((a,b)=>a+b,0) / n);
                const lastNums = last.nums;
                const groupBase = (predSum + lastNums[0] * 3 + lastNums[2] * 7) % 28;
                const isSpecial = confidence >= 80;
                const groupNum = String(groupBase).padStart(2, '0');
                const groupLabel = isSpecial ? '特组' + groupNum : '组' + groupNum;

                // ===== 杀组（兼容框架 + 结构保护）=====
                // 多维评分只决定"杀大单还是杀小双"，不允许杀掉 26.9% 的高概率形态
                const kill = this._killGuard(def, rawScores);
                if (kill !== def) {
                    const guardedCombos = this._combosWithGuard(kill, rawScores);
                    rec1 = guardedCombos[0];
                    rec2 = guardedCombos[1];
                }
                const predictCombos = [rec1, rec2];

                return {
                    killGroup: kill,
                    predictCombos: predictCombos,
                    confidence,
                    // 多维评分专用数据
                    structuralGuard: true,
                    theoreticalHit: 76.9,
                    multiDim: {
                        rec1, rec2, def, remaining,
                        scores: `${String(score1).padStart(2,'0')}/${String(score2).padStart(2,'0')}/${String(score3).padStart(2,'0')}/${String(score4).padStart(2,'0')}`,
                        status,
                        groupLabel,
                        groupNum,
                        isSpecial,
                        predSum,
                        factorWeights: dynWeights,
                        rawScores: { ...rawScores },
                        miss: { ...miss }
                    }
                };
            },

            // ----- 统一预测入口（所有算法均经过交叉验证） -----
            predict(algName, history3, prevGroup, prevSum, currentNums, fullHistoryPrev, weights) {
                let kill = null;
                let rawResult = null;
                switch (algName) {
                    case 'shuying_v1': rawResult = this.shuyingV1(history3); break;
                    case 'shuying_v2': rawResult = this.shuyingV2(history3); break;
                    case 'module1': kill = this.module1(prevGroup); break;
                    case 'module2': kill = this.module2(fullHistoryPrev.slice().reverse().map(h=>h.sum)); break;
                    case 'module3': kill = this.module3(fullHistoryPrev.slice().reverse().map(h=>h.combo)); break;
                    case 'module4': kill = this.module4(prevSum); break;
                    case 'module5': kill = this.module5(currentNums[0],currentNums[1],currentNums[2]); break;
                    case 'fusion_vote': kill = this.fusionVote(fullHistoryPrev, prevGroup, prevSum, currentNums, weights); break;
                    case 'jingpai': kill = this.jingpai(fullHistoryPrev); break;
                    case 'fengpai': kill = this.fengpai(fullHistoryPrev); break;
                    case 'tongpai': kill = this.tongpai(fullHistoryPrev); break;
                    case 'qisha': kill = this.qisha(fullHistoryPrev); break;
                    case 'yisha': kill = this.yisha(fullHistoryPrev); break;
                    case 'shisha': kill = this.shisha(fullHistoryPrev); break;
                    case 'modchain': kill = this.modchain(fullHistoryPrev); break;
                    case 'wuji': {
                        const result = this.wuji(fullHistoryPrev);
                        rawResult = { killGroup: result.killGroup, predictCombos: result.predictCombos, confidence: result.confidence };
                        break;
                    }
                    case 'double_group': {
                        const result = this.predictDoubleGroup(fullHistoryPrev);
                        rawResult = {
                            killGroup: result.killGroup,
                            predictCombos: result.predictCombos,
                            confidence: result.confidence
                        };
                        break;
                    }
                    case 'meta_ensemble': {
                        rawResult = this.predictMetaEnsemble(fullHistoryPrev);
                        break;
                    }
                    case 'meta_ensemble_pro': {
                        rawResult = this.predictMetaEnsemblePro(fullHistoryPrev);
                        break;
                    }
                    case 'bayes_lowpair': {
                        rawResult = this.bayesLowPair(fullHistoryPrev);
                        break;
                    }
                    case 'value_invest': {
                        rawResult = this.valueInvest(fullHistoryPrev);
                        break;
                    }
                    case 'mean_reversion': {
                        rawResult = this.meanReversion(fullHistoryPrev);
                        break;
                    }
                    case 'chase_0_27': {
                        rawResult = this.chaseZeroTwentySeven(fullHistoryPrev);
                        break;
                    }
                    case 'multi_dim_score': {
                        rawResult = this.predictMultiDimScore(fullHistoryPrev);
                        break;
                    }
                    case 'structural': {
                        rawResult = this.structuralPrior(fullHistoryPrev);
                        break;
                    }
                    default: rawResult = this.shuyingV1(history3); break;
                }
                // 构建统一原始预测结果
                if (!rawResult) {
                    if (!kill) return { killGroup:'--', predictCombos:['--','--'] };
                    rawResult = { killGroup: kill, predictCombos: Utils.getPredictFromKill(kill) };
                }
                if (rawResult.killGroup === '--') return rawResult;

                // ===== 结构保护收口（全场统一）=====
                // 无论哪个算法产出杀组，只要落在高概率形态（大双/小单 26.9%），
                // 就改杀低概率形态（大单/小双 23.1%），命中率下限即为 76.9%。
                if (rawResult.killGroup !== '--') {
                    const lowFirst = this._killGuard(rawResult.killGroup, null);
                    if (lowFirst !== rawResult.killGroup) {
                        rawResult.killGroup = lowFirst;
                        rawResult.predictCombos = this._combosWithGuard(lowFirst, null);
                    }
                    this._markGuard(rawResult);
                }
                // 所有算法统一经过多维交叉校准；原始算法判断保存在 baseKillGroup。
                rawResult = this.refineWithCrossDimensions(algName, rawResult, fullHistoryPrev || []);
                return rawResult;
            },
        };

// ---- 适配层：统一纯函数契约 ----
const COMBOS = ['小单', '小双', '大单', '大双'];
const DEFAULT_PREDICTION = { kill: '大单', pair: ['小单', '大双'], confidence: 76.9 };

function normalizeHistory(history) {
  if (!Array.isArray(history)) return [];
  const out = [];
  for (const d of history) {
    if (!d || !Array.isArray(d.nums) || d.nums.length !== 3) continue;
    const nums = d.nums.map(Number);
    if (!nums.every((x) => Number.isInteger(x) && x >= 0 && x <= 9)) continue;
    const sum = nums[0] + nums[1] + nums[2];
    out.push({ nbr: d.nbr, nums, sum, combo: Utils.judgeSizeOdd(sum) });
  }
  return out;
}

function makePredict(id) {
  return (history) => {
    const hist = normalizeHistory(history);
    if (hist.length < 3) return { ...DEFAULT_PREDICTION, pair: [...DEFAULT_PREDICTION.pair] };
    const last = hist[hist.length - 1];
    let raw;
    try {
      raw = Algorithms.predict(id, hist.slice(-3), last.combo, last.sum, last.nums, hist);
    } catch {
      return { ...DEFAULT_PREDICTION, pair: [...DEFAULT_PREDICTION.pair] };
    }
    if (!raw || !COMBOS.includes(raw.killGroup) ||
        !Array.isArray(raw.predictCombos) || raw.predictCombos.length < 2 ||
        !raw.predictCombos.every((c) => COMBOS.includes(c))) {
      return { ...DEFAULT_PREDICTION, pair: [...DEFAULT_PREDICTION.pair] };
    }
    // 结构保护已在原 predict 内收口；此处再兜底一次，保证契约
    let kill = raw.killGroup;
    let pair = raw.predictCombos.slice(0, 2);
    if (!CONFIG.KILL_GUARD.includes(kill)) {
      kill = Algorithms._killGuard(kill, null);
      pair = Algorithms._combosWithGuard(kill, null);
    }
    return {
      kill,
      pair,
      confidence: Number.isFinite(raw.confidence) ? raw.confidence : 50,
    };
  };
}

const META = [
  ['bayes_lowpair', 'core', '主推', 'v7 贝叶斯择杀：只在大单/小双上做后验选择，多因子 log-odds 合成，信号弱时回退结构冷热。'],
  ['meta_ensemble_pro', 'core', '推荐', '反重复、一阶/二阶转移、遗漏、近期频率与全算法投票的加权集成。'],
  ['structural', 'core', '数学', '结构先验：精确枚举概率，多窗口冷热差在低概率对中择杀，理论下限 76.9%。'],
  ['double_group', 'core', '因子', '12 因子加权评分（频率/马尔可夫/遗漏/相似窗口等），动态因子权重，结构保护择杀。'],
  ['multi_dim_score', 'core', '评分', '多维星谱：Dirichlet 先验 + 多阶马尔可夫 + 指数遗漏等 8 因子，EMA 动态权重。'],
  ['chase_0_27', 'core', '特码', '以 0/27 极值遗漏方向推导杀组（结构保护内）；极值每期理论概率恒 0.1%。'],
  ['fusion_vote', 'core', '集成', '逆行星、轨道捕手、冷热星探、引力锚点、超新星五模块等权投票，结构保护收口。'],
  ['shuying_v1', 'core', '启发', '近三期和值代入固定算式取模映射四形态，纯启发式。'],
  ['shuying_v2', 'core', '启发', '近三期号码位拼接取模映射四形态，纯启发式。'],
  ['module1', 'core', '基础', '反重复模块：上期形态映射到对侧形态，结构保护。'],
  ['module2', 'core', '基础', '趋势模块：近 3 期与近 5 期均值和值方向择杀，结构保护。'],
  ['module3', 'core', '基础', '冷热模块：近 10 期频率与遗漏杀热，结构保护。'],
  ['module4', 'core', '基础', '锚点模块：上期和值相对 14 的偏离择杀，结构保护。'],
  ['module5', 'core', '基础', '数字模块：上期三位号码固定算式取模映射形态，结构保护。'],
  ['jingpai', 'school', '流派', '北辰派：近三期和值、中间位与尾数取模映射四形态。'],
  ['fengpai', 'school', '流派', '流星派：近两期各位置数字线性组合后取模。'],
  ['tongpai', 'school', '流派', '银河派：近三期首尾位与和值尾数取模。'],
  ['qisha', 'school', '流派', '奇点杀：近三期中间位与和值尾数决定大小单双。'],
  ['yisha', 'school', '流派', '异轨杀：近三期和值尾数相加取模。'],
  ['shisha', 'school', '流派', '势能杀：近 20 期与之前 20 期大小/单双占比变化反向取形态。'],
  ['modchain', 'school', '流派', '星链法：上期三位号码链式乘加取模映射形态。'],
  ['wuji', 'school', '流派', '无垠算法：频率、遗漏、转移、趋势四路加权投票。'],
  ['meta_ensemble', 'stat', '集成', '各算法推荐投票、杀组扣分的经典集成，结构保护。'],
  ['value_invest', 'stat', '统计', '长期与短期频率差 + 遗漏比例寻找被低估形态，结构保护。'],
  ['mean_reversion', 'stat', '统计', '多窗口 z-score 偏离 + 理论先验锚定，结构保护。'],
];

export const ORBIT_ALGORITHMS = META.map(([id, group, tag, desc]) => ({
  id,
  name: CONFIG.ALGORITHM_NAMES[id],
  group,
  tag,
  desc,
  predict: makePredict(id),
}));
