// ===== Vocab Study: all the app logic =====
const $ = id => document.getElementById(id);
const PILES = ["Any day of the week", "I know it, but sometimes I confuse it with another term or misspell it.",
               "You just reminded me this term existed", "Wtf is ts ..."];
const SHORT = ["Any day", "Mix-ups", "Reminded", "Wtf"];
const HARD_MINUTES = 15, STRIKES = 3;

// ---------- Parser: Quizlet PDF text -> [{ term, def }] ----------
function parse(raw) {
  raw = raw.replace(/^\d+ \/ \d+$/gm, "").replace(/^.*\n\s*Study online at.*$/gm, "");
  const w = raw.split(/\s+/).filter(Boolean), out = [];
  const caps = s => /[A-Z]/.test(s) && s === s.toUpperCase();
  let c = null, inTerm = false;
  w.forEach((t, i) => {
    const next = w[i + 1] || "";
    if (/^\d+\.$/.test(t) && caps(next)) { c = null; return; } // "14." starts a new card
    if (!c) { c = { term: [], def: [] }; out.push(c); inTerm = true; }
    if (inTerm && caps(t) && !(t === "A" && !caps(next))) c.term.push(t); // "A sovereign..." starts the definition
    else { inTerm = false; c.def.push(t); }
  });
  return out.filter(c => c.term.length && c.def.length)
            .map(c => ({ term: c.term.join(" "), def: c.def.join(" ") }));
}

// A set is either pasted Quizlet PDF text ("raw") or ready-made cards ([{ term, def }])
const RANK = { crossword: 3, quizlet: 2, amsco: 1 };
const DECKS = SETS.map(s => ({ name: s.name, tier: RANK[s.tier] ? s.tier : "amsco", cards: s.cards || parse(s.raw) }));

// ---------- Where each term comes from (one entry per term, no duplicates) ----------
// A term in several decks counts once, under its highest source: crossword > quizlet > amsco.
const LIKELY_SET = new Set(typeof LIKELY === "undefined" ? [] : LIKELY);
const REG = {};
DECKS.forEach(d => d.cards.forEach(c => {
  const r = REG[c.term];
  if (!r || RANK[d.tier] > RANK[r.tier]) REG[c.term] = { tier: d.tier, deck: d, card: c, likely: LIKELY_SET.has(c.term) };
}));
const MIDTERM = { name: "Midterm drill", pooled: true, cards: Object.values(REG).map(r => ({ ...r.card, _deck: r.deck })) };
// How often a term shows up while drilling (multiplied by its pile: Any day 1x, Mix-ups 2x, Reminded 3x, Wtf 4x)
const TIERW = { crossword: 4, quizlet: 2, amsco: 1 }, STARX = { quizlet: 1.25, amsco: 1.5 };
function weightOf(term) {
  const r = REG[term]; if (!r) return 1;
  return TIERW[r.tier] * (r.likely && STARX[r.tier] || 1);
}
const TAGS = { crossword: "Crossword", quizlet: "Quizlet", amsco: "AMSCO" };
function chip(term) {
  const r = REG[term]; if (!r) return "";
  return `<span class="chip ${r.tier}">${TAGS[r.tier]}</span>` + (r.likely && r.tier !== "crossword" ? `<span class="chip star">★ Likely on the test</span>` : "");
}
let deck = DECKS[0], mode = "cards", again = () => {}, timer;
let queue = [], pos = 0, total = 0, cur = null, missed = new Map(), waiting = false;
let chosen = [true, true, true, true], streak = 0, strikes = 0;

// ---------- Saved progress (each browser, each set) ----------
const key = () => "vocab:" + deck.name;
const blank = () => ({ pile: 3, tries: 0, misses: 0 });
function load(d = deck) { try { return JSON.parse(localStorage.getItem("vocab:" + d.name)) || {}; } catch { return {}; } }
function stat(term, d = deck) { return load(d)[term] || blank(); }
function update(term, fn, d = deck) {
  const p = load(d); p[term] = p[term] || blank(); fn(p[term]);
  try { localStorage.setItem("vocab:" + d.name, JSON.stringify(p)); } catch {}
}
function best(n, d = deck) { // reads the best drill streak, and saves n if it beats it
  let b = 0;
  try { b = Math.max(n || 0, +localStorage.getItem("vocab-best:" + d.name) || 0); localStorage.setItem("vocab-best:" + d.name, b); } catch {}
  return b;
}

// ---------- Helpers ----------
function show(id) {
  document.querySelectorAll("section").forEach(s => s.hidden = s.id !== id);
  $("filter").hidden = !(mode === "cards" || mode === "practice");
  // top bar: highlight the tab you're on, hide tabs on the dashboard
  const tab = { deck: "t-deck", cards: "t-cards", practice: "t-practice", hard: "t-hard", drill: "t-drill", problems: "t-problems",
                unit: uTimed ? "t-timed" : "t-unit", unitDone: uTimed ? "t-timed" : "t-unit" }[mode];
  $("tabs").hidden = mode === "dash";
  document.querySelectorAll("#tabs button").forEach(b => b.classList.toggle("active", b.id === tab));
  $("crumb").innerHTML = mode === "dash" ? "Dashboard" : `<a href="#" onclick="startDash(); return false">Dashboard</a> › ${esc(deck.name)}`;
}
function stop() { clearInterval(timer); }
const shuffle = a => a.map(x => [Math.random(), x]).sort((p, q) => p[0] - q[0]).map(p => p[1]);
const worstFirst = cards => shuffle(cards).sort((a, b) => stat(b.term).pile - stat(a.term).pile);
const picked = () => deck.cards.filter(c => chosen[stat(c.term).pile]);
const hint = (term, n) => (HINTS[term] || [])[n] || "No hint for this word yet.";
const clean = s => s.toUpperCase().trim().replace(/\s+/g, " ");
const esc = s => s.replace(/[&<>"]/g, ch => "&#" + ch.charCodeAt(0) + ";");
const EMPTY = "None of your cards are in the piles you picked. Pick different piles above.";

// Shows the right answer with the letters you missed in red
function diff(ans, right) {
  const m = ans.length, n = right.length;
  const L = [...Array(m + 1)].map(() => Array(n + 1).fill(0));
  for (let a = m - 1; a >= 0; a--) for (let b = n - 1; b >= 0; b--)
    L[a][b] = ans[a] === right[b] ? L[a + 1][b + 1] + 1 : Math.max(L[a + 1][b], L[a][b + 1]);
  let a = 0, b = 0, out = "";
  while (b < n) {
    if (a < m && ans[a] === right[b]) { out += right[b]; a++; b++; }
    else if (a < m && L[a + 1][b] >= L[a][b + 1]) a++;
    else { out += "<mark>" + (right[b] === " " ? "&nbsp;" : right[b]) + "</mark>"; b++; }
  }
  return out;
}

function results(title, line, items) {
  $("resTitle").textContent = title;
  $("resLine").textContent = line;
  $("resList").innerHTML = items.join("");
  $("againBtn").hidden = mode === "problems" || line === EMPTY;
  show("results");
}
const missedList = () => [...missed].map(([t, a]) =>
  `<li><span class="term">${diff(a, t)}</span><br><span class="small">You wrote ${a ? esc(a) : "nothing"}</span></li>`);

// ---------- Pile picker (flashcards + practice) ----------
function drawFilter() {
  const all = chosen.every(Boolean);
  $("filter").innerHTML = `<span class="small">Study:</span><button class="${all ? "on" : ""}" onclick="choose(-1)">All cards</button>` +
    SHORT.map((s, n) => `<button class="${chosen[n] && !all ? "on" : ""}" onclick="choose(${n})">${n + 1}. ${s}</button>`).join("");
}
function choose(n) {
  if (n < 0) chosen = [true, true, true, true];
  else if (chosen.every(Boolean)) chosen = chosen.map((_, k) => k === n);
  else { chosen[n] = !chosen[n]; if (!chosen.some(Boolean)) chosen = [true, true, true, true]; }
  drawFilter(); again();
}

// ---------- Flashcards ----------
function startCards() {
  mode = "cards"; again = startCards; stop();
  queue = worstFirst(picked()); pos = 0;
  show("cards"); drawCard();
}
function drawCard() {
  drawPiles();
  if (pos >= queue.length)
    return results(queue.length ? "Flashcards done" : "No cards here", queue.length ? `You sorted all ${queue.length} cards.` : EMPTY, []);
  const c = queue[pos];
  $("cardDef").textContent = c.def;
  $("cardTerm").textContent = c.term;
  $("cardHint").textContent = hint(c.term, 0);
  $("cardTerm").hidden = $("cardHint").hidden = true;
  $("cardTag").innerHTML = chip(c.term);
  $("cardCount").textContent = `Card ${pos + 1} of ${queue.length}`;
}
function flip() { $("cardTerm").hidden = !$("cardTerm").hidden; }
function pick(n) {
  if (mode !== "cards" || pos >= queue.length) return;
  update(queue[pos].term, s => s.pile = n); pos++; drawCard();
}
// Each pile is a stack of cards that gets thicker as it fills up
function drawPiles() {
  const p = load(), count = [0, 0, 0, 0];
  deck.cards.forEach(c => count[(p[c.term] || blank()).pile]++);
  $("piles").innerHTML = PILES.map((label, n) => {
    const layers = Math.min(8, Math.ceil(count[n] / 3));
    const shadow = [...Array(layers)].map((_, k) => `0 ${(k + 1) * 4}px 0 -1px var(--card), 0 ${(k + 1) * 4}px 0 0 var(--rule)`).join(", ") || "none";
    return `<button class="pile" style="box-shadow:${shadow}; margin-bottom:${layers * 4}px" onclick="pick(${n})">
      <b>${n + 1}</b>${label}<small>${count[n]} card${count[n] === 1 ? "" : "s"}</small></button>`;
  }).join("");
}

// ---------- Practice, hard test and drilling ----------
function startTest(m) {
  mode = m; again = () => startTest(m); stop();
  missed = new Map(); pos = 0; streak = 0; strikes = 0; cur = null;
  queue = m === "hard" ? shuffle(deck.cards) : m === "practice" ? worstFirst(picked()) : [];
  total = queue.length;
  $("testBulb").hidden = m === "hard"; $("timer").hidden = m !== "hard";
  if (m === "hard") {
    const end = Date.now() + HARD_MINUTES * 60000;
    const tick = () => {
      const s = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      $("timer").textContent = Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
      if (!s) finishTest();
    };
    tick(); timer = setInterval(tick, 1000);
  }
  show("test"); drawQ();
}
// Drilling odds = pile (1x to 4x) times source (see weightOf). Never the same word twice in a row.
function drillPick() {
  const pool = deck.cards.filter(c => c !== cur || deck.cards.length < 2);
  const w = pool.map(c => (stat(c.term, c._deck || deck).pile + 1) * weightOf(c.term));
  let r = Math.random() * w.reduce((t, x) => t + x, 0);
  return pool.find((c, k) => (r -= w[k]) < 0) || pool[0];
}
function drawCount() {
  $("qCount").textContent = mode === "drill"
    ? `Streak ${streak}    Strikes ${"✗".repeat(strikes)}${"○".repeat(STRIKES - strikes)}    Best ${best()}`
    : `Word ${Math.min(pos + 1, queue.length)} of ${queue.length}` + (mode === "hard" ? "" : `, ${missed.size} missed`);
}
function drawQ() {
  waiting = false;
  if (mode === "drill") cur = drillPick();
  else { if (pos >= queue.length) return finishTest(); cur = queue[pos]; }
  $("qDef").textContent = cur.def;
  $("qHint").textContent = hint(cur.term, 1); $("qHint").hidden = true;
  $("qTag").innerHTML = mode === "hard" ? "" : chip(cur.term);
  $("answer").value = ""; $("answer").readOnly = false; $("answer").focus();
  $("feedback").innerHTML = "";
  drawCount();
}
function check() {
  if (waiting) { // Enter again = next word
    if (mode === "drill" && strikes >= STRIKES) return finishDrill();
    pos++; return drawQ();
  }
  const c = cur, ans = clean($("answer").value);
  if (!ans) return;
  const right = ans === c.term || (c.alt && ans === c.alt); // "alt" = another answer that also counts
  update(c.term, s => { s.tries++; if (!right) { s.misses++; if (s.pile === 0) s.pile = 1; } }, c._deck || deck);
  if (!right && !missed.has(c.term)) missed.set(c.term, ans);
  if (mode === "hard") { pos++; return drawQ(); }
  if (mode === "practice" && !right) queue.push(c); // missed words come back at the end
  if (mode === "drill") right ? streak++ : strikes++;
  waiting = true; $("answer").readOnly = true;
  const over = mode === "drill" && strikes >= STRIKES;
  $("feedback").innerHTML = (right ? `<p class="good">Correct.</p>`
    : `<p class="bad">Answer: <span class="term">${diff(ans, c.term)}</span></p><p class="small">Red letters are the ones you got wrong or left out.</p>`)
    + `<p class="small">Press Enter to ${over ? "see your score" : "keep going"}.</p>`;
  drawCount();
}
function finishTest() {
  stop();
  if (mode === "hard") queue.slice(pos).forEach(c => { if (!missed.has(c.term)) missed.set(c.term, ""); });
  if (!total) return results("No cards here", EMPTY, []);
  log(mode === "hard" ? "Hard test" : "Practice test", total - missed.size, total);
  results(mode === "hard" ? "Hard test done" : "Practice done",
    `${total - missed.size} of ${total} right` + (mode === "hard" ? "." : " on the first try."), missedList());
}
function finishDrill() {
  log("Drilling", streak, null);
  results("Three strikes", `Your streak: ${streak}. Your best: ${best(streak)}.`, missedList());
}

// ---------- Problem words ----------
function problems() {
  mode = "problems"; again = problems; stop();
  const p = load();
  const list = deck.cards.filter(c => p[c.term] && p[c.term].misses)
    .sort((a, b) => p[b.term].misses / p[b.term].tries - p[a.term].misses / p[a.term].tries);
  results("Problem words", list.length ? "Missed most often, worst first." : "No misses yet. Take a test first.",
    list.map(c => `<li><span class="term">${c.term}</span><br><span class="small">Missed ${p[c.term].misses} of ${p[c.term].tries} tries, in "${SHORT[p[c.term].pile]}"</span></li>`));
}

// ---------- Keyboard: Space flips, H shows the hint, 1-4 sorts ----------
document.addEventListener("keydown", e => {
  if (/INPUT|SELECT/.test(e.target.tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
  if (mode !== "cards" || $("cards").hidden) return;
  if (e.key === " ") { e.preventDefault(); document.activeElement.blur(); flip(); }
  else if (e.key === "h" || e.key === "H") $("cardHint").hidden = false;
  else if (["1", "2", "3", "4"].includes(e.key)) pick(+e.key - 1);
});

// ---------- Score history (the dashboard sidebar will read this) ----------
function log(kind, score, total) {
  try {
    const h = JSON.parse(localStorage.getItem("vocab-history")) || [];
    h.unshift({ deck: deck.name, kind, score, total, date: new Date().toISOString() });
    localStorage.setItem("vocab-history", JSON.stringify(h.slice(0, 200)));
  } catch {}
}

// ---------- Unit test (questions.js) and last-minute review (reviews.js) ----------
const LETTERS = "ABCDE";
const testFor = (d = deck) => (typeof TESTS === "undefined" ? [] : TESTS).find(t => t.deck === d.name);
const reviewFor = (d = deck) => (typeof REVIEWS === "undefined" ? [] : REVIEWS).find(r => r.deck === d.name);
let uq = [], ui = 0, uRight = 0, uWrong = [], uTimed = false, uDone = false;

function navExtras() { // the pooled Midterm drill only has the Drilling tab; unit tabs only if the deck has a test
  document.querySelectorAll("#tabs button").forEach(b => b.hidden = !!deck.pooled && b.id !== "t-drill");
  if (!deck.pooled) $("t-unit").hidden = $("t-timed").hidden = !testFor();
}
function startMidterm() { deck = MIDTERM; navExtras(); startTest("drill"); }
function startUnit(timed) {
  const t = testFor(); if (!t) return startCards();
  mode = "unit"; again = () => startUnit(timed); stop();
  uTimed = timed; uq = shuffle(t.questions); ui = 0; uRight = 0; uWrong = [];
  $("uTimer").hidden = !timed;
  if (timed) { // 1 minute per question, like the AP exam
    const end = Date.now() + uq.length * 60000;
    const tick = () => {
      const s = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      $("uTimer").textContent = Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
      if (!s) finishUnit();
    };
    tick(); timer = setInterval(tick, 1000);
  }
  show("unit"); drawUnit();
}
function drawUnit() {
  if (ui >= uq.length) return finishUnit();
  const q = uq[ui]; uDone = false;
  $("uCount").textContent = `Question ${ui + 1} of ${uq.length}` + (uTimed ? "" : `, ${uRight} right so far`);
  $("uSrc").textContent = q.src;
  $("uQ").textContent = q.q;
  $("uImg").innerHTML = (q.img || []).map(f => `<img src="${f}" alt="Picture for this question">`).join("");
  $("uChoices").innerHTML = q.c.map((c, n) => `<button class="choice" onclick="answer(${n})"><b>${LETTERS[n]}</b>${c}</button>`).join("");
  $("uWhy").innerHTML = "";
}
function answer(n) {
  if (uDone || mode !== "unit") return;
  const q = uq[ui], right = n === q.a; uDone = true;
  if (right) uRight++; else uWrong.push([q, n]);
  if (uTimed) { ui++; return drawUnit(); } // timed: explanations wait until the end
  const b = $("uChoices").children;
  b[q.a].classList.add("right"); if (!right) b[n].classList.add("wrong");
  $("uWhy").innerHTML = `<p class="${right ? "good" : "bad"}">${right ? "Correct." : "Not quite. The answer is " + LETTERS[q.a] + "."}</p>
    <p class="why">${q.why}</p><button class="main" onclick="nextQ()">Next question</button>`;
}
function nextQ() { ui++; drawUnit(); }
function finishUnit() {
  stop();
  if (mode !== "unit") return;
  uq.slice(ui).forEach(q => uWrong.push([q, -1])); // timed out: unanswered count as wrong
  mode = "unitDone";
  log(uTimed ? "Unit test (timed)" : "Unit test", uRight, uq.length);
  results(uTimed ? "Timed unit test done" : "Unit test done", `${uRight} of ${uq.length} right.`,
    uWrong.map(([q, n]) => `<li><b>${esc(q.q)}</b><br><span class="small">You picked ${n < 0 ? "nothing" : LETTERS[n]}. Answer: ${LETTERS[q.a]}, ${esc(q.c[q.a])}</span><p class="why">${q.why}</p></li>`));
}
// Keyboard for the unit test: A-E (or 1-5) answers, Enter goes to the next question
document.addEventListener("keydown", e => {
  if (mode !== "unit" || $("unit").hidden || /INPUT|SELECT/.test(e.target.tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === "Enter") { if (uDone && !uTimed) { e.preventDefault(); nextQ(); } return; }
  const k = e.key.toUpperCase(), n = LETTERS.includes(k) ? LETTERS.indexOf(k) : "12345".indexOf(k);
  if (k.length === 1 && n >= 0 && n < uq[ui].c.length) answer(n);
});

// ---------- Dashboard: deck tiles, search, and the sidebar ----------
const PILE_COLORS = ["var(--p0)", "var(--p1)", "var(--p2)", "var(--p3)"];
function counts(d) { const p = load(d), c = [0, 0, 0, 0]; d.cards.forEach(x => c[(p[x.term] || blank()).pile]++); return c; }
function history() { try { return JSON.parse(localStorage.getItem("vocab-history")) || []; } catch { return []; } }
const scoreText = x => x.total == null ? "Streak " + x.score : x.score + "/" + x.total;
const pileBar = c => `<div class="pbar">${c.map((n, k) => n ? `<span style="flex:${n}; background:${PILE_COLORS[k]}"></span>` : "").join("")}</div>`;

function startDash() {
  mode = "dash"; again = startDash; stop(); drawTiles(); drawSidebar();
  $("midInfo").textContent = `${MIDTERM.cards.length} terms from every deck, each one once. Crossword terms come up the most.`;
  show("dash");
}
function drawTiles() {
  const f = $("search").value.trim().toLowerCase();
  const list = DECKS.map((d, n) => [d, n]).filter(([d]) => d.name.toLowerCase().includes(f));
  $("tiles").innerHTML = list.length ? list.map(([d, n]) => `<button class="tile" onclick="openDeck(${n})">
      <b>${esc(d.name)}</b><span class="small">${d.cards.length} words${testFor(d) ? " + unit test" : ""}</span>${pileBar(counts(d))}</button>`).join("")
    : `<p class="small">No decks match "${esc(f)}".</p>`;
}
function drawSidebar() {
  const day = s => new Date(s).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const h = history().slice(0, 8);
  $("recent").innerHTML = h.length ? h.map(x => `<li><b>${scoreText(x)}</b> ${esc(x.kind)}<br><span class="small">${esc(x.deck)}, ${day(x.date)}</span></li>`).join("")
    : `<li class="small">Take a test and your scores show up here.</li>`;
  $("streaks").innerHTML = [MIDTERM, ...DECKS].map(d => `<li><b>${best(0, d)}</b> ${esc(d.name)}</li>`).join("");
  $("wtfs").innerHTML = DECKS.map(d => `<li><b>${counts(d)[3]}</b> ${esc(d.name)}</li>`).join("");
}

// ---------- Deck page: skim everything ----------
function openDeck(n) { deck = DECKS[n]; navExtras(); deckPage(); }
function deckPage() {
  mode = "deck"; again = deckPage; stop();
  const c = counts(deck), r = reviewFor(), last = history().find(x => x.deck === deck.name);
  $("dTitle").textContent = deck.name;
  $("dStats").textContent = `${deck.cards.length} words, best drilling streak ${best()}` + (last ? `, last score: ${scoreText(last)} on ${last.kind}` : "");
  $("dBar").innerHTML = pileBar(c) + `<p class="small">${c.map((n, k) => `<i style="background:${PILE_COLORS[k]}"></i>${SHORT[k]}: ${n}`).join(" &nbsp; ")}</p>`;
  $("dReview").hidden = !r;
  if (r) {
    $("revBody").innerHTML = r.html;
    $("revTime").textContent = `(about ${Math.max(1, Math.round($("revBody").textContent.split(/\s+/).length / 200))} min)`;
  }
  drawTerms(); show("deckpage"); window.scrollTo(0, 0);
}
function drawTerms() {
  const p = load(), hide = $("hideDefs").checked;
  $("terms").innerHTML = deck.cards.map(c => { const k = (p[c.term] || blank()).pile;
    return `<li><i style="background:${PILE_COLORS[k]}" title="${SHORT[k]}"></i><b>${esc(c.term)}</b>${hide ? "" : " " + esc(c.def)}</li>`; }).join("");
}

// ---------- Onboarding (first visit, and the "How to use" button) ----------
const odds = `<table><tr><th>Source</th><th>Odds</th><th>Pile</th><th>Odds</th></tr>
<tr><td><span class="chip crossword">Crossword</span></td><td>4x</td><td>Any day</td><td>1x</td></tr>
<tr><td><span class="chip quizlet">Quizlet</span> <span class="chip star">★</span></td><td>2.5x</td><td>Mix-ups</td><td>2x</td></tr>
<tr><td><span class="chip quizlet">Quizlet</span></td><td>2x</td><td>Reminded</td><td>3x</td></tr>
<tr><td><span class="chip amsco">AMSCO</span> <span class="chip star">★</span></td><td>1.5x</td><td>Wtf</td><td>4x</td></tr>
<tr><td><span class="chip amsco">AMSCO</span></td><td>1x</td><td></td><td></td></tr></table>`;
const SLIDES = [
  `<h1 class="logo">Afloat</h1><p class="sub">Because that jerk keeps trying to drown us in unreasonable amounts of work.</p>`,
  `<h2>Find your deck</h2><p>The dashboard has a tile for every deck. Search for one, then click it to open its home page: every term at a glance (tick <b>Hide definitions</b> to quiz yourself) and a last-minute review if it has one.</p>
   <p>The panel on the right keeps your recent scores, best streaks, and how many cards are stuck in the Wtf pile. Open <b>How to use</b> at the top right any time to see this again.</p>`,
  `<h2>Flashcards and piles</h2><p>Click the card or press <b>Space</b> to flip it. Press <b>H</b> for a hint. Then sort it with <b>1, 2, 3, or 4</b>:</p>
   <p>1 Any day of the week<br>2 I know it, but I mix it up or misspell it<br>3 You just reminded me this existed<br>4 Wtf is ts ...</p>
   <p>Your piles make the site smarter: the flashcards show your worst piles first, and the <b>Study</b> buttons at the top let you practice just one pile.</p>`,
  `<h2>The tests</h2><p><b>Practice test:</b> you see a definition and type the term (caps are automatic). Words you miss come back at the end.</p>
   <p><b>Hard test:</b> every word, 15 minutes, no hints, no feedback until the end.</p>
   <p><b>Drilling:</b> never ends until you get 3 strikes. Beat your best streak.</p>
   <p><b>Unit test:</b> real-style multiple choice with an explanation after every question. The timed one gives a minute per question and explains everything at the end. <b>Problem words</b> lists what you miss most.</p>`,
  `<h2>Midterm drill, and why some terms show up more</h2><p>On the dashboard, <b>Midterm drill</b> mixes every term from every deck, each one only once. Terms we think matter most come up more:</p>
   <p><span class="chip crossword">Crossword</span> the teacher's crossword terms, guaranteed on the test<br><span class="chip quizlet">Quizlet</span> from the Quizlet sets<br><span class="chip amsco">AMSCO</span> from the textbook's key terms<br><span class="chip star">★</span> a Quizlet or AMSCO term we think is likely to show up</p>
   ${odds}<p class="small">The two odds multiply. A crossword term in your Wtf pile shows up 16 times as often as an AMSCO term you know cold. No word repeats back to back.</p>`,
  `<h2>Your progress</h2><p>Everything you do saves on this device in this browser. It follows you if you come back, but clearing your browser data erases it, and your phone and laptop keep separate progress.</p>
   <p>Each deck's home page has a reset button if you want a fresh start. Now go get that A.</p>`
];
let si = 0;
function openIntro() { si = 0; $("intro").hidden = false; drawIntro(); }
function closeIntro() { $("intro").hidden = true; try { localStorage.setItem("sameboat-intro", "1"); } catch {} }
function drawIntro() {
  $("introBody").innerHTML = SLIDES[si];
  $("introBack").hidden = si === 0;
  $("introNext").textContent = si === 0 ? "Show me how" : si === SLIDES.length - 1 ? "Let's go" : "Next";
  $("introDots").innerHTML = SLIDES.map((_, k) => `<i class="${k === si ? "on" : ""}"></i>`).join("");
  $("intro").classList.toggle("splash", si === 0);
}
function introNext() { if (si === SLIDES.length - 1) return closeIntro(); si++; drawIntro(); }
function introBack() { if (si > 0) { si--; drawIntro(); } }
document.addEventListener("keydown", e => { // while the intro is open, the arrow keys drive it and nothing behind it reacts
  if ($("intro").hidden) return;
  e.stopPropagation();
  if (e.key === "ArrowRight" || e.key === "Enter") { e.preventDefault(); introNext(); }
  else if (e.key === "ArrowLeft") introBack();
  else if (e.key === "Escape") closeIntro();
}, true);

// ---------- Setup ----------
$("search").oninput = drawTiles;
$("hideDefs").onchange = drawTerms;
$("answer").onkeydown = e => { if (e.key === "Enter") check(); };
$("reset").onclick = () => { if (confirm(`Clear your progress for ${deck.name}?`)) { localStorage.removeItem(key()); localStorage.removeItem("vocab-best:" + deck.name); again(); } };
$("bubbles").innerHTML = Array.from({ length: 14 }, (_, k) => { const z = 6 + (k * 7) % 16;
  return `<i style="left:${(k * 37) % 100}%; width:${z}px; height:${z}px; animation-duration:${10 + (k * 3) % 9}s; animation-delay:${-((k * 5) % 11)}s"></i>`; }).join("");
drawFilter(); startDash();
try { if (!localStorage.getItem("sameboat-intro")) openIntro(); } catch { openIntro(); }
