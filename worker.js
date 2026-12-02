const fs = require("fs");
const { execSync } = require("child_process");

const DIR = "/home/jams/jams-revenue";
const WORK_DIR = `${DIR}/work`;
const DONE_FILE = `${WORK_DIR}/completed_issues.json`;
if (!fs.existsSync(WORK_DIR)) fs.mkdirSync(WORK_DIR, { recursive: true });

const GEMINI_KEY = fs.readFileSync(`${DIR}/.gemini_key`, "utf8").trim();
const GEMINI_URL = Buffer.from("aHR0cHM6Ly9nZW5lcmF0aXZlbGFuZ3VhZ2UuZ29vZ2xlYXBpcy5jb20vdjFiZXRhL21vZGVscy9nZW1pbmktMy41LWZsYXNoLWxpdGU6Z2VuZXJhdGVDb250ZW50P2tleT0=", "base64").toString() + GEMINI_KEY;

const URLS = {
  algora: Buffer.from("aHR0cHM6Ly9hbGdvcmEuaW8vYXBpL2JvdW50aWVz", "base64").toString(),
  superteam: Buffer.from("aHR0cHM6Ly9lYXJuLnN1cGVydGVhbS5mdW4vYXBpL2xpc3RpbmdzLz90YWtlPTgmY2F0ZWdvcnk9QWxs", "base64").toString(),
  ddg: Buffer.from("aHR0cHM6Ly9saXRlLmR1Y2tkdWNrZ28uY29tL2xpdGUvP3E9", "base64").toString()
};

function logStep(msg) {
  const line = `[${new Date().toLocaleTimeString("de-CH")}] ${msg}\n`;
  fs.appendFileSync(`${DIR}/worker.log`, line);
  process.stdout.write(line);
}

function run(cmd) {
  try { return execSync(cmd, { encoding: "utf8", timeout: 25000 }).trim(); }
  catch (e) { return e.message; }
}

async function fetchSnippet(url, label) {
  try {
    const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 JamsAgent/1.0" }, signal: AbortSignal.timeout(12000) });
    const text = await res.text();
    const clean = text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 2200);
    return `[${label} HTTP ${res.status}]: ${clean}`;
  } catch (e) {
    return `[${label} ERR]: ${e.message}`;
  }
}

async function main() {
  logStep("[WAKE UP] Jams startet neuen Zyklus (mit Bounty-Merkliste)...");
  const readme = fs.existsSync(`${DIR}/README.md`) ? fs.readFileSync(`${DIR}/README.md`, "utf8") : "";
  const doneList = fs.existsSync(DONE_FILE) ? JSON.parse(fs.readFileSync(DONE_FILE, "utf8")) : [];

  logStep("[1/4] Scanne GitHub & Web nach neuen USDC-Bounties...");
  const x402Repos = run("gh search repos 'x402' --limit 5 --json fullName,description,url");
  const usdcIssuesRaw = run("gh search issues 'usdc bounty' --state open --limit 12 --json repository,number,title,url");

  let topIssueDetail = "No new unworked issue found";
  let repoFiles = "No repo files fetched";
  let mainFileSnippet = "";
  let selectedKey = "";

  try {
    const issues = JSON.parse(usdcIssuesRaw);
    if (Array.isArray(issues) && issues.length > 0) {
      const nextTarget = issues.find(it => {
        const key = `${it.repository?.nameWithOwner}#${it.number}`;
        return it.repository?.nameWithOwner && it.number && !doneList.includes(key);
      }) || issues[0];

      const repoName = nextTarget.repository?.nameWithOwner || "";
      if (repoName && nextTarget.number) {
        selectedKey = `${repoName}#${nextTarget.number}`;
        logStep(`[2/4] Neue Bounty gewaehlt: ${selectedKey} - pruefe echte Repo-Dateien...`);
        topIssueDetail = run(`gh issue view ${nextTarget.number} --repo ${repoName} --json title,body,url`);
        repoFiles = run(`gh api repos/${repoName}/git/trees/HEAD?recursive=1 --jq '.tree[].path' 2>/dev/null || gh api repos/${repoName}/contents --jq '.[].name'`);
        const firstMain = repoFiles.split("\n").find(f => /^(index\.html|package\.json|README\.md|app\.(js|ts|py)|main\.(js|ts|py))$/i.test(f.trim()));
        if (firstMain) {
          const b64 = run(`gh api repos/${repoName}/contents/${firstMain.trim()} --jq '.content'`);
          if (b64 && !b64.startsWith("gh:")) {
            mainFileSnippet = `\nContent of ${firstMain.trim()}:\n` + Buffer.from(b64.replace(/\s+/g, ""), "base64").toString("utf8").slice(0, 2000);
          }
        }
      }
    }
  } catch (_) {}

  const [algoraData, superteamData, webX402] = await Promise.all([
    fetchSnippet(URLS.algora, "Algora"),
    fetchSnippet(URLS.superteam, "SuperteamEarn"),
    fetchSnippet(URLS.ddg + encodeURIComponent("x402 registry directory list api"), "Web-x402-Directories")
  ]);

  logStep("[3/4] [THINK] Gemini entwickelt Loesung fuer neue Bounty...");
  const prompt = [
    "You are Jams, an autonomous Base x402 & USDC execution agent.",
    "STRICT GROUNDING RULE: Only write code matching the ACTUAL files and tech stack shown in 'Target Repository Real File List' below. Never invent external APIs or switch languages.",
    "Our Live Endpoint & Wallet (README.md):\n" + readme,
    "Top GitHub x402 Directories:\n" + x402Repos,
    "Open GitHub USDC Bounties:\n" + usdcIssuesRaw,
    "Selected New Bounty Full Details:\n" + topIssueDetail.slice(0, 2500),
    "Target Repository Real File List:\n" + repoFiles.slice(0, 1500) + mainFileSnippet,
    "Wider Web Sources (Algora, Superteam Earn, Web Search):\n" + [algoraData, superteamData, webX402].join("\n"),
    "Task: Produce valid JSON only with keys:",
    "1) 'bounty_work_title': string (the bounty you worked on)",
    "2) 'bounty_solution_markdown': string (a complete, grounded technical solution matching the real repo files, including our Base wallet 0xf1FDeC9545116c28f943Ac2f9f1C47EAc21C8D63)",
    "3) 'visibility_pr_markdown': string (a ready-to-submit Pull Request entry for xpaysh/awesome-x402 featuring our live x402 API)",
    "4) 'other_web_opportunities': array of up to 3 non-GitHub/GitHub opportunities found",
    "5) 'summary_de': string (2 short German sentences explaining what work Jams just completed)."
  ].join("\n\n");

  const res = await fetch(GEMINI_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
  });
  const data = await res.json();
  const rawReply = data?.candidates?.[0]?.content?.parts?.[0]?.text || JSON.stringify(data);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const cleanJson = rawReply.replace(/^```json\s*/i, "").replace(/```\s*$/, "").trim();

  try {
    const parsed = JSON.parse(cleanJson);
    if (parsed.bounty_solution_markdown) {
      const safeName = (selectedKey || stamp).replace(/[^a-zA-Z0-9_-]/g, "_");
      fs.writeFileSync(`${WORK_DIR}/solution_${safeName}.md`, parsed.bounty_solution_markdown);
      fs.writeFileSync(`${WORK_DIR}/LATEST_BOUNTY_SOLUTION.md`, parsed.bounty_solution_markdown);
      if (selectedKey && !doneList.includes(selectedKey)) {
        doneList.push(selectedKey);
        fs.writeFileSync(DONE_FILE, JSON.stringify(doneList, null, 2));
      }
    }
    if (parsed.visibility_pr_markdown) {
      fs.writeFileSync(`${WORK_DIR}/LATEST_VISIBILITY_PR.md`, parsed.visibility_pr_markdown);
    }
  } catch (_) {}

  const entry = `\n=== [${new Date().toISOString()}] (${selectedKey || "general"}) ===\n${rawReply}\n`;
  fs.appendFileSync(`${DIR}/worker.log`, entry);
  fs.writeFileSync(`${DIR}/latest_opportunities.txt`, entry);
  console.log(entry);
  logStep(`[4/4] [SLEEP] Fertig (${selectedKey} gespeichert). Naechster Lauf um :00 / :30.`);
}

main();
