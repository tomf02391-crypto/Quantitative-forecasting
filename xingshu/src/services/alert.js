// 职责：漏推自检——超时无新期号告警、恢复通知。
// alert.js — 漏推自检（纯逻辑，可单测）
// worker 每轮把 notify.js 的输出喂进来：期号推进 = 健康；
// 超过阈值（默认 8 分钟 ≈ 2 期多）没见到新期号 → 告警一次；恢复后发恢复通知。
// 用户主动 /off 暂停时不告警。

export class PushMonitor {
  constructor({ staleMs = 8 * 60 * 1000, now = () => Date.now() } = {}) {
    this.staleMs = staleMs;
    this.now = now;
    this.lastPeriod = null;
    this.lastAdvanceAt = this.now();
    this.paused = false;
    this.alerted = false;
  }

  // 返回 null 或 {type:"stale"|"recovered", period, staleMinutes}
  observe(output) {
    const text = String(output || "");
    if (text.includes("推送已暂停")) { this.paused = true; return null; }
    if (text.includes("已静默播报") || text.includes("预测未更新")) this.paused = false;

    const m = text.match(/(?:已静默播报|预测未更新)\s+(\d+)/);
    if (m) {
      const period = Number(m[1]);
      if (this.lastPeriod === null || period > this.lastPeriod) {
        this.lastPeriod = period;
        this.lastAdvanceAt = this.now();
        if (this.alerted) {
          this.alerted = false;
          return { type: "recovered", period };
        }
        return null;
      }
    }
    return this.check();
  }

  // BCLC 维护窗：夏令时北京19:00-19:30 / 冬令时20:00-20:30，期间无开奖不告警
  inMaintenance() {
    const now = new Date(this.now());
    const van = new Intl.DateTimeFormat("en-US",{timeZone:"America/Vancouver",timeZoneName:"shortOffset"}).format(now);
    const dst = van.includes("GMT-7");
    const bj = new Date(now.getTime() + 8*3600e3);
    const mins = bj.getUTCHours()*60 + bj.getUTCMinutes();
    const start = dst ? 19*60 : 20*60;
    return mins >= start - 5 && mins <= start + 40;
  }
  check() {
    if (this.paused || this.alerted) return null;
    if (this.inMaintenance()) { this.lastAdvanceAt = this.now(); return null; }
    const stale = this.now() - this.lastAdvanceAt;
    if (stale >= this.staleMs) {
      this.alerted = true;
      return { type: "stale", period: this.lastPeriod, staleMinutes: Math.round(stale / 60000) };
    }
    return null;
  }
}
