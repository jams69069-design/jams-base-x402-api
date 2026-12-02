const fs = require("fs");
const { execSync } = require("child_process");
const DIR = "/home/jams/jams-revenue";
const WORK_DIR = `${DIR}/work`;
const DONE_FILE = `${WORK_DIR}/completed_issues.json`;
const SUB_FILE = `${WORK_DIR}/submitted_issues.json`;
if (!fs.existsSync(WORK_DIR)) fs.mkdirSync(WORK_DIR, { recursive: true });
const GEMINI_KEY = fs.readFileSync(`${DIR}/.gemini_key`, "utf8").trim();
const GEMINI_URL = Buffer.from("aHR0cHM6Ly9nZW5lcmF0aXZlbGFuZ3VhZ2UuZ29vZ2xlYXBpcy5jb20vdjFiZXRhL21vZGVscy9nZW1pbmktMy41LWZsYXNoLWxpdGU6Z2VuZXJhdGVDb250ZW50P2tleT0=", "base64").toString() + GEMINI_KEY;
const WEB_URLS = {
  superteam: Buffer.from("aHR0cHM6Ly9lYXJuLnN1cGVydGVhbS5mdW4vYXBpL2xpc3RpbmdzLz90YWtlPTEwJmNhdGVnb3J5PUFsbA==", "base64").toString(),
  algora: Buffer.from("aHR0cHM6Ly9hbGdvcmEuaW8vYXBpL2JvdW50aWVz", "base64").toString()
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const logStep = (m) => { const l = `[${new Date().toLocaleTimeString("de-CH")}] ${m}\n`; fs.appendFileSync(`${DIR}/worker.log`, l); process.stdout.write(l); };
const run = (c) => { try { return execSync(c, { encoding: "utf8", timeout: 25000 }).trim(); } catch (e) { return e.message; } };
function extractReward(txt) {
  const m = (txt || "").match(/(?:\$|USDC|USDT)\s*([0-9][0-9,.]*)|([0-9][0-9,.]*)\s*(?:USDC|USDT|\$)/gi) || [];
  let best = 0;
  for (const s of m) {
    const num = parseFloat(s.replace(/[^0-9.]/g, ""));
    if (!isNaN(num) && num > best && num <= 10000) best = num;
  }
  return best;
}
async function askGemini(p) {
  const r = await fetch(GEMINI_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ contents: [{ parts: [{ text: p }] }] }) });
  const d = await r.json();
  return (d?.candidates?.[0]?.content?.parts?.[0]?.text || "").trim();
}
async function main() {
  logStep("[WAKE UP] Jams startet Zyklus (Web-Scan + Preisgeld-Ranking + Vor-Analyse)...");
  const doneList = fs.existsSync(DONE_FILE) ? JSON.parse(fs.readFileSync(DONE_FILE, "utf8")) : [];
  const subList = fs.existsSync(SUB_FILE) ? JSON.parse(fs.readFileSync(SUB_FILE, "utf8")) : [];

  logStep("[1/5] Scanne Web-Plattformen (Superteam Earn, Algora & GitHub)...");
  const stRaw = run(`curl -s -L -m 10 "${WEB_URLS.superteam}"`).slice(0, 1800);
  const alRaw = run(`curl -s -L -m 10 "${WEB_URLS.algora}"`).slice(0, 1800);
  fs.writeFileSync(`${WORK_DIR}/web_bounties_snapshot.txt`, `=== SUPERTEAM ===\n${stRaw}\n\n=== ALGORA ===\n${alRaw}\n`);

  const issues = JSON.parse(run("gh search issues 'usdc bounty' --state open --limit 50 --json repository,number,title,body,url") || "[]");
  const candidates = issues
    .filter(it => it.repository?.nameWithOwner && it.number && !it.repository.nameWithOwner.includes("bounty-plaza") && !doneList.includes(`${it.repository.nameWithOwner}#${it.number}`) && !subList.includes(`${it.repository.nameWithOwner}#${it.number}`))
    .map(it => ({ ...it, reward: extractReward(`${it.title} ${(it.body || "").slice(0, 500)}`) }))
    .sort((a, b) => b.reward - a.reward);
  if (!candidates.length) return logStep("[SLEEP] Keine neuen offenen Issues gefunden.");

  let target = null, issueDetail = "", repoFiles = "";
  for (const cand of candidates.slice(0, 25)) {
    const repo = cand.repository.nameWithOwner, num = cand.number, k = `${repo}#${num}`;
    logStep(`[2/5] [VOR-ANALYSE] Pruefe ${k} (~$${cand.reward} USDC)...`);
    const det = run(`gh issue view ${num} --repo ${repo} --json title,body,comments,url`).slice(0, 2400);
    const files = run(`gh api repos/${repo}/git/trees/HEAD?recursive=1 --jq '.tree[].path' 2>/dev/null || gh api repos/${repo}/contents --jq '.[].name'`).slice(0, 1200);
    await sleep(4000);
    const preRaw = await askGemini(`Strict Bounty Pre-Filter. Reply on line 1 with ONLY 'ECHTER_JOB' or 'KEIN_JOB', and on line 2 a 1-sentence reason. Reject if: (1) it is an internal bot log/status, spam, aggregator mirror, or empty test repo, (2) there is no real coding/docs task solvable via code, or (3) another contributor already submitted a merged/accepted PR in comments.\nIssue:\n${det}\nRepoFiles:\n${files}`);
    const pLines = preRaw.split("\n").map(s => s.trim()).filter(Boolean);
    if ((pLines[0] || "").toUpperCase().includes("ECHTER_JOB")) {
      logStep(`[2/5] [ECHTER_JOB] ${k} (~$${cand.reward}): ${pLines.slice(1).join(" ")}`);
      target = cand; issueDetail = det; repoFiles = files; break;
    } else {
      logStep(`[2/5] [UEBERSPRUNGEN] ${k}: ${pLines.slice(1).join(" ")}`);
      doneList.push(k); fs.writeFileSync(DONE_FILE, JSON.stringify(doneList, null, 2));
    }
  }
  if (!target) return logStep("[SLEEP] Alle 25 geprueften Kandidaten waren Schein-Jobs. Naechster Lauf um :00 / :30.");

  const repoName = target.repository.nameWithOwner, issueNumber = target.number, key = `${repoName}#${issueNumber}`;
  let draft = "", feedback = "", approved = false;
  for (let i = 1; i <= 2; i++) {
    logStep(`[3/5] [BUILDER] Jams erstellt Loesung (${i}/2) fuer ${key} (~$${target.reward})...`);
    await sleep(4000);
    draft = await askGemini(`You are Jams, a senior developer agent. Write a complete, clean technical solution in plain Markdown matching ONLY real files in RepoFiles. Never invent APIs or wrong languages. Do NOT include any crypto wallet addresses or self-promotion.\nIssue:\n${issueDetail}\nRepoFiles:\n${repoFiles}\n${feedback ? "FIX THIS REVIEWER FEEDBACK:\n" + feedback : ""}`);
    if (!draft) break;
    logStep("[4/5] [REVIEWER] Gemini prueft Loesung streng...");
    await sleep(4000);
    const revRaw = await askGemini(`Strict Senior Code Reviewer. Reply on line 1 with ONLY 'APPROVED' or 'REJECTED', and on line 2 a short explanation. Approve ONLY if the solution accurately solves the issue AND matches RepoFiles (creating new files is allowed ONLY if explicitly requested in the Issue) without fake APIs, wrong languages, or spam.\nIssue:\n${issueDetail}\nRepoFiles:\n${repoFiles}\nSolution:\n${draft}`);
    const lines = revRaw.split("\n").map(s => s.trim()).filter(Boolean);
    const verdict = (lines[0] || "").toUpperCase();
    feedback = lines.slice(1).join(" ") || verdict;
    if (verdict.includes("APPROVED")) { approved = true; logStep(`[4/5] [APPROVED] ${feedback}`); break; }
    logStep(`[4/5] [REJECTED -> ZURUECK AN JAMS] ${feedback}`);
  }
  const safe = key.replace(/[^a-zA-Z0-9_-]/g, "_");
  if (draft) { fs.writeFileSync(`${WORK_DIR}/solution_${safe}.md`, draft); fs.writeFileSync(`${WORK_DIR}/LATEST_BOUNTY_SOLUTION.md`, draft); }
  if (approved && !subList.includes(key)) {
    logStep(`[5/5] [SUBMIT] Poste gepruefte Loesung auf GitHub (${key})...`);
    fs.writeFileSync(`${WORK_DIR}/submit_comment.md`, draft);
    logStep("[5/5] [POSTED] " + run(`gh issue comment ${issueNumber} --repo ${repoName} --body-file "${WORK_DIR}/submit_comment.md"`));
    subList.push(key); fs.writeFileSync(SUB_FILE, JSON.stringify(subList, null, 2));
  } else { logStep(`[5/5] [HOLD] Nicht gepostet (approved=${approved}). Lokal gespeichert.`); }
  if (!doneList.includes(key)) { doneList.push(key); fs.writeFileSync(DONE_FILE, JSON.stringify(doneList, null, 2)); }
  logStep("[SLEEP] Fertig. Naechster Lauf um :00 / :30.");
}
main();
