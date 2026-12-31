// build.js 追加段：把 NQL 新算法结果写进静态 API（追加到原 build.js 的 main 尾部逻辑之前执行）
// 实际实现：在 build.js 里 import nova.js，全量训练后输出 api/nova.json
import fs from "node:fs";
import path from "node:path";
import { novaReport, novaText } from "./nova.js";

export function writeNova(DATA_DIR, db, nextNbr) {
  const rows = Object.values(db).sort((a, b) => Number(a.nbr) - Number(b.nbr))
    .map(r => ({ nbr: r.nbr, sum: r.sum, combination: r.combo }));
  const rep = novaReport(rows.slice(-3200), rows.slice(-60));
  const out = {
    at: new Date().toISOString(),
    nextNbr: String(nextNbr),
    trained: rep.trained,
    nova: rep.nova,  // {algo,cn,kill,double,probs,conf,rationale}
    text: novaText(rep, nextNbr),
  };
  fs.writeFileSync(path.join(DATA_DIR, "nova.json"), JSON.stringify(out));
  console.log(`nova: 杀${rep.nova.kill} 双${rep.nova.double.join('+')} 训练${rep.trained}期`);
  return out;
}
