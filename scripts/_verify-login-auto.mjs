import { checkLogin } from "../src/login-state.js";
for (const env of ["INS02","INS03","INS04","INS05","INS06","INS08","INS09","INS10","TK01"]) {
  const r = await checkLogin(env);
  console.log(`  ${env.padEnd(6)} state=${String(r.state).padEnd(7)} platform=${String(r.platform||"?").padEnd(9)} cookies=${String(r.cookies).padEnd(3)} ${r.note || ""}`);
}
