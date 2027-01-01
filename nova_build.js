// nova_build.js — NQL + SG-3 杀组专用引擎输出到 api/nova.json
import fs from "node:fs";
import path from "node:path";
import { novaReport, novaText, sgReport } from "./nova.js";

export function writeNova(DATA_DIR, db, nextNbr, officialKill, officialRate) {
  const rows = Object.values(db).sort((a, b) => Number(a.nbr) - Number(b.nbr))
    .map(r => ({ nbr: r.nbr, sum: r.sum, combination: r.combo }));
  const rep = novaReport(rows.slice(-3200), rows.slice(-60));
  const sg = sgReport(rows.slice(-3200), rows.slice(-60), officialKill, officialRate);
  const out = {
    at: new Date().toISOString(),
    nextNbr: String(nextNbr),
    trained: rep.trained,
    nova: rep.nova,
    sg: sg.sg,
    text: novaText(rep, nextNbr),
  };
  fs.writeFileSync(path.join(DATA_DIR, "nova.json"), JSON.stringify(out));
  console.log(`nova: 杀${rep.nova.kill} 双${rep.nova.double.join('+')} 训练${rep.trained}期`);
  console.log(`sg-3: 杀${sg.sg.kill} 双${sg.sg.double.join('+')} 置信${sg.sg.conf}% 官方w=${sg.sg.official.weight}`);
  return out;
}
