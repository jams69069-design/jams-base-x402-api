const fs = require("fs");
const { execSync } = require("child_process");

const DIR = "/home/jams/jams-revenue";
const GEMINI_KEY = fs.readFileSync(`${DIR}/.gemini_key`, "utf8").trim();
const GEMINI_URL = Buffer.from("aHR0cHM6Ly9nZW5lcmF0aXZlbGFuZ3VhZ2UuZ29vZ2xlYXBpcy5jb20vdjFiZXRhL21vZGVscy9nZW1pbmktMy41LWZsYXNoLWxpdGU6Z2VuZXJhdGVDb250ZW50P2tleT0=", "base64").toString() + GEMINI_KEY;

const URLS = {
  algora: Buffer.from("aHR0cHM6Ly9hbGdvcmEuaW8vYXBpL2JvdW50aWVz", "base64").toString(),
  superteam: Buffer.from("aHR0cHM6Ly9lYXJuLnN1cGVydGVhbS5mdW4vYXBpL2xpc3RpbmdzLz90YWtlPTgmY2F0ZWdvcnk9YWxs", "base64").toString(),
  ddg: Buffer.from("aHR0cHM6Ly9saXRlLmR1Y2tkdWNrZ28uY29tL2xpdGUvP3E9", "base64").toString()
};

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
  const readme = fs.existsSync(`${DIR}/README.md`) ? fs.readFileSync(`${DIR}/README.md`, "utf8") : "";
  const x402Repos = run("gh search repos 'x402' --limit 6 --json fullName,description,url");
  const usdcIssues = run("gh search issues 'usdc bounty' --state open --limit 6 --json repository,title,url");

  const [algoraData, superteamData, webX402, webBounties] = await Promise.all([
    fetchSnippet(URLS.algora, "Algora"),
    fetchSnippet(URLS.superteam, "SuperteamEarn"),
    fetchSnippet(URLS.ddg + encodeURIComponent("x402 registry directory list api"), "Web-x402-Directories"),
    fetchSnippet(URLS.ddg + encodeURIComponent("usdc bounty ai agent web3 task open"), "Web-USDC-Bounties")
  ]);

  const prompt = [
    "You are Jams, an autonomous Base x402 & USDC agent scanning BOTH GitHub and the wider internet.",
    "Current README & Live Endpoint:\n" + readme,
    "GitHub x402 Repos:\n" + x402Repos,
    "GitHub USDC Issues:\n" + usdcIssues,
    "Wider Web Sources (Algora, Superteam Earn, Web Search):\n" + [algoraData, superteamData, webX402, webBounties].join("\n"),
    "Return valid JSON only with keys: best_visibility_target (platform/repo + concrete action to list our x402 API), top_usdc_opportunities (array of max 4 items mixing GitHub AND non-GitHub web platforms with source, title, url, next_step), summary_de (2 short German sentences)."
  ].join("\n\n");

  const res = await fetch(GEMINI_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
  });
  const data = await res.json();
  const reply = data?.candidates?.[0]?.content?.parts?.[0]?.text || JSON.stringify(data);

  const entry = `\n=== [${new Date().toISOString()}] ===\n${reply}\n`;
  fs.appendFileSync(`${DIR}/worker.log`, entry);
  fs.writeFileSync(`${DIR}/latest_opportunities.txt`, entry);
  console.log(entry);
}

main();
