const fs = require("fs");
const { execSync } = require("child_process");
const DIR = "/home/jams/jams-revenue";
const WORK_DIR = `${DIR}/work`;
const DONE_FILE = `${WORK_DIR}/completed_issues.json`;
const SUB_FILE = `${WORK_DIR}/submitted_issues.json`;
if (!fs.existsSync(WORK_DIR)) fs.mkdirSync(WORK_DIR, { recursive: true });
const GEMINI_KEY = fs.readFileSync(`${DIR}/.gemini_key`, "utf8").trim();
const GEMINI_URL = Buffer.from("aHR0cHM6Ly9nZW5lcmF0aXZlbGFuZ3VhZ2UuZ29vZ2xlYXBpcy5jb20vdjFiZXRhL21vZGVscy9nZW1pbmktMy41LWZsYXNoLWxpdGU6Z2VuZXJhdGVDb250ZW50P2tleT0=", "base64").toString() + GEMINI_KEY;
const URLS = {
  superteam: Buffer.from("aHR0cHM6Ly9lYXJuLnN1cGVydGVhbS5mdW4vYXBpL2xpc3RpbmdzLz90YWtlPTgmY2F0ZWdvcnk9QWxs", "base64").toString()
};
const logStep = (m) => { const l = `[${new Date().toLocaleTimeString("de-CH")}] ${m}\n`; fs.appendFileSync(`${DIR}/worker.log`, l); process.stdout.write(l); };
const run = (c) => { try { return execSync(c, { encoding: "utf8", timeout: 25000 }).trim(); } catch (e) { return e.message; } };
async function askGemini(p) {
  const r = await fetch(GEMINI_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ contents: [{ parts: [{ text: p }] }] }) });
  const d = await r.json();
  return (d?.candidates?.[0]?.content?.parts?.[0]?.text || "").trim();
}
async function main() {
  logStep("[WAKE UP] Jams startet Zyklus (Direkt-Markdown Builder + Reviewer)...");
  const doneList = fs.existsSync(DONE_FILE) ? JSON.parse(fs.readFileSync(DONE_FILE, "utf8")) : [];
  const subList = fs.existsSync(SUB_FILE) ? JSON.parse(fs.readFileSync(SUB_FILE, "utf8")) : [];
  logStep("[1/5] Suche neue offene USDC-Bounties...");
  const issues = JSON.parse(run("gh search issues 'usdc bounty' --state open --limit 15 --json repository,number,title,url") || "[]");
  const target = issues.find(it => it.repository?.nameWithOwner && it.number && !doneList.includes(`${it.repository.nameWithOwner}#${it.number}`) && !subList.includes(`${it.repository.nameWithOwner}#${it.number}`)) || issues[0];
  if (!target) return logStep("[SLEEP] Keine offenen Issues gefunden.");
  const repoName = target.repository.nameWithOwner, issueNumber = target.number, key = `${repoName}#${issueNumber}`;
  logStep(`[2/5] Pruefe echte Repo-Dateien fuer ${key}...`);
  const issueDetail = run(`gh issue view ${issueNumber} --repo ${repoName} --json title,body,url`).slice(0, 2200);
  const repoFiles = run(`gh api repos/${repoName}/git/trees/HEAD?recursive=1 --jq '.tree[].path' 2>/dev/null || gh api repos/${repoName}/contents --jq '.[].name'`).slice(0, 1400);
  let draft = "", feedback = "", approved = false;
  for (let i = 1; i <= 2; i++) {
    logStep(`[3/5] [BUILDER] Jams erstellt Loesung (${i}/2) fuer ${key}...`);
    draft = await askGemini(`You are Jams, a senior developer agent. Write a complete, clean technical solution in plain Markdown matching ONLY real files in RepoFiles. Never invent APIs or wrong languages. Do NOT include any crypto wallet addresses or self-promotion.\nIssue:\n${issueDetail}\nRepoFiles:\n${repoFiles}\n${feedback ? "FIX THIS REVIEWER FEEDBACK:\n" + feedback : ""}`);
    if (!draft) break;
    logStep("[4/5] [REVIEWER] Gemini prueft Loesung streng...");
    const revRaw = await askGemini(`Strict Senior Code Reviewer. Reply on line 1 with ONLY 'APPROVED' or 'REJECTED', and on line 2 a short explanation. Approve ONLY if the solution accurately solves the issue AND strictly matches RepoFiles without fake APIs, wrong languages, or spam.\nIssue:\n${issueDetail}\nRepoFiles:\n${repoFiles}\nSolution:\n${draft}`);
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
  const sum = `\n=== [${new Date().toISOString()}] ${key} | approved=${approved} ===\nFeedback: ${feedback}\n`;
  fs.appendFileSync(`${DIR}/worker.log`, sum); fs.writeFileSync(`${DIR}/latest_opportunities.txt`, sum);
  logStep("[SLEEP] Fertig. Naechster Lauf um :00 / :30.");
}
main();
