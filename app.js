const ESP32_HOST = new URLSearchParams(location.search).get("ip") || "grapes-sps.local";
const ESP32_URL = `http://${ESP32_HOST}`;
const MAX_RUN_SEC = 144 * 3600;
const DAY_SEC = 24 * 3600;
const STORAGE_KEY = "grapes_sps_history_v1";

const WINDOW_SEC = {
  "5M": 5 * 60,
  "15M": 15 * 60,
  "60M": 60 * 60,
  "144H": MAX_RUN_SEC
};

let connected = false;
let activePeriod = "144H";
let historyData = [];
let minMassSeen = null;
let lastRecordedSec = -10;
const hoverState = {};

const CHANNELS = [
  { id: "canvasMass",         key: "mass_g",     color: "#2ee65b", unit: "g",   span: 4.0, name: "MASS" },
  { id: "canvasLoss",         key: "loss_pct",   color: "#38bdf8", unit: "%",   span: 5.0, name: "MASS_LOSS" },
  { id: "canvasHumidity",     key: "smart_hum",  color: "#e879f9", unit: "%RH", span: 8.0, name: "SMART_HUM" },
  { id: "canvasTemp",         key: "smart_temp", color: "#facc15", unit: "°C",  span: 2.5, name: "SMART_TEMP" },
  { id: "canvasCtrlHumidity", key: "ctrl_hum",   color: "#2dd4bf", unit: "%RH", span: 8.0, name: "CTRL_HUM" },
  { id: "canvasCtrlTemp",     key: "ctrl_temp",  color: "#fb923c", unit: "°C",  span: 2.5, name: "CTRL_TEMP" }
];

function fmtTime(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  const h = String(Math.floor(sec / 3600)).padStart(2, "0");
  const m = String(Math.floor((sec % 3600) / 60)).padStart(2, "0");
  const s = String(sec % 60).padStart(2, "0");
  return `${h}:${m}:${s}`;
}

function fmtAxisTick(sec, mode, spanSec) {
  sec = Math.max(0, sec);
  if (mode === "144H") {
    return `Day ${Math.round(sec / DAY_SEC)}`;
  }
  if (mode === "5M" || mode === "15M") {
    const total = Math.round(sec);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return s === 0 ? `${m}m` : `${m}:${String(s).padStart(2, "0")}`;
  }
  if (mode === "60M") {
    const totalMin = Math.round(sec / 60);
    if (totalMin < 120) return `${totalMin}m`;
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return `${h}h${String(m).padStart(2, "0")}`;
  }
  if (spanSec < 3600) {
    const total = Math.round(sec);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  }
  if (spanSec < DAY_SEC) {
    return `${(sec / 3600).toFixed(1)}h`;
  }
  return `Day ${(sec / DAY_SEC).toFixed(1)}`;
}

function updateClock() {
  document.getElementById("topClockDisplay").textContent = new Date().toTimeString().slice(0, 8);
}

function loadHistory() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      historyData = Array.isArray(parsed) ? parsed : [];
    }
  } catch (_) {
    historyData = [];
  }
}

function saveHistory() {
  try {
    if (historyData.length > 15000) historyData = historyData.slice(-15000);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(historyData));
  } catch (_) {}
}

function clearLocalDisplays() {
  document.getElementById("valMass").textContent = "---";
  document.getElementById("valInitMass").textContent = "INIT: ---";
  document.getElementById("valMinMass").textContent = "MIN: ---";
  document.getElementById("valLoss").textContent = "---";
  document.getElementById("valLossGrams").textContent = "-0.0g";
  document.getElementById("valHumidity").textContent = "---";
  document.getElementById("valTemp").textContent = "---";
  document.getElementById("valCtrlHumidity").textContent = "---";
  document.getElementById("valCtrlTemp").textContent = "---";
  document.getElementById("uiStopwatchDisplay").textContent = "00:00:00";
  document.getElementById("metaBlock").textContent = "DAY 0/6 (0.00h / 144.0h)";
  document.getElementById("valBlockRight").textContent = "DAY 0/6";
  [
    "noSignalMass", "noSignalLoss", "noSignalHumidity",
    "noSignalTemp", "noSignalCtrlHumidity", "noSignalCtrlTemp"
  ].forEach(id => {
    document.getElementById(id).style.display = "flex";
  });
}

function setOffline() {
  connected = false;
  const banner = document.getElementById("topStatusBanner");
  banner.textContent = "OFFLINE";
  banner.classList.add("disconnected");

  const badge = document.getElementById("espConnBadge");
  badge.textContent = "ESP32: DISCONNECTED";
  badge.className = "status-offline";

  document.getElementById("uiStopwatchDisplay").classList.add("offline");
  const pill = document.getElementById("uiTimerStatePill");
  pill.textContent = "OFFLINE";
  pill.classList.add("offline");
}

function applyFrame(d) {
  connected = true;

  const banner = document.getElementById("topStatusBanner");
  banner.textContent = d.running ? "LIVE TELEMETRY" : "PAUSED";
  banner.classList.remove("disconnected");

  const badge = document.getElementById("espConnBadge");
  badge.textContent = "ESP32: CONNECTED";
  badge.className = "status-online";

  document.getElementById("relayBadge").textContent =
    `MIST: ${d.mist_on ? "ON" : "OFF"} • COOL: ${d.cool_on ? "ON" : "OFF"} • FAN: ${d.fan_on ? "ON" : "OFF"}`;

  const sec = Number(d.elapsed_sec || 0);
  const hrs = Number(d.elapsed_hours || sec / 3600);
  const dayIdx = Math.min(6, Math.floor(hrs / 24));

  const tmr = document.getElementById("uiStopwatchDisplay");
  tmr.textContent = fmtTime(sec);
  tmr.classList.remove("offline");

  const pill = document.getElementById("uiTimerStatePill");
  pill.textContent = d.running ? "RUNNING" : "PAUSED";
  pill.classList.toggle("offline", !d.running);

  document.getElementById("metaBlock").textContent =
    `DAY ${dayIdx}/6 (${hrs.toFixed(2)}h / 144.0h)`;
  document.getElementById("valBlockRight").textContent = `DAY ${dayIdx}/6`;

  if (d.hx711_ok) {
    const m = Number(d.mass_g);
    if (minMassSeen === null || (m > 0 && m < minMassSeen)) minMassSeen = m;
    document.getElementById("valMass").textContent = m.toFixed(1);
    document.getElementById("valInitMass").textContent = `INIT: ${Number(d.init_mass_g).toFixed(1)}g`;
    document.getElementById("valMinMass").textContent = `MIN: ${(minMassSeen ?? m).toFixed(1)}g`;
    document.getElementById("valLoss").textContent = Number(d.loss_pct).toFixed(1);
    document.getElementById("valLossGrams").textContent = `-${Number(d.loss_g).toFixed(1)}g`;
    document.getElementById("noSignalMass").style.display = "none";
    document.getElementById("noSignalLoss").style.display = "none";
  } else {
    document.getElementById("valMass").textContent = "---";
    document.getElementById("valLoss").textContent = "---";
    document.getElementById("noSignalMass").style.display = "flex";
    document.getElementById("noSignalLoss").style.display = "flex";
  }

  if (d.smart_dht_ok && d.smart_hum !== null && d.smart_temp !== null) {
    document.getElementById("valHumidity").textContent = Number(d.smart_hum).toFixed(1);
    document.getElementById("valTemp").textContent = Number(d.smart_temp).toFixed(1);
    document.getElementById("noSignalHumidity").style.display = "none";
    document.getElementById("noSignalTemp").style.display = "none";
  } else {
    document.getElementById("valHumidity").textContent = "---";
    document.getElementById("valTemp").textContent = "---";
    document.getElementById("noSignalHumidity").style.display = "flex";
    document.getElementById("noSignalTemp").style.display = "flex";
  }

  if (d.ctrl_dht_ok && d.ctrl_hum !== null && d.ctrl_temp !== null) {
    document.getElementById("valCtrlHumidity").textContent = Number(d.ctrl_hum).toFixed(1);
    document.getElementById("valCtrlTemp").textContent = Number(d.ctrl_temp).toFixed(1);
    document.getElementById("noSignalCtrlHumidity").style.display = "none";
    document.getElementById("noSignalCtrlTemp").style.display = "none";
  } else {
    document.getElementById("valCtrlHumidity").textContent = "---";
    document.getElementById("valCtrlTemp").textContent = "---";
    document.getElementById("noSignalCtrlHumidity").style.display = "flex";
    document.getElementById("noSignalCtrlTemp").style.display = "flex";
  }

  if (sec < lastRecordedSec - 5) {
    historyData = [];
    minMassSeen = null;
    lastRecordedSec = -10;
  }
  if (historyData.length === 0 || sec - lastRecordedSec >= 2) {
    lastRecordedSec = sec;
    historyData.push({
      clock: new Date().toTimeString().slice(0, 8),
      elapsed_sec: sec,
      elapsed_hours: hrs,
      mass_g: d.hx711_ok ? Number(d.mass_g) : null,
      loss_pct: d.hx711_ok ? Number(d.loss_pct) : null,
      smart_hum: d.smart_dht_ok ? Number(d.smart_hum) : null,
      smart_temp: d.smart_dht_ok ? Number(d.smart_temp) : null,
      ctrl_hum: d.ctrl_dht_ok ? Number(d.ctrl_hum) : null,
      ctrl_temp: d.ctrl_dht_ok ? Number(d.ctrl_temp) : null
    });
    saveHistory();
  }
}

async function pollEsp32() {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 1600);
  try {
    const res = await fetch(`${ESP32_URL}/api/telemetry`, { cache: "no-store", signal: ctrl.signal });
    if (!res.ok) throw new Error("HTTP");
    const data = await res.json();
    applyFrame(data);
  } catch (_) {
    setOffline();
  } finally {
    clearTimeout(t);
  }
}

async function sendCommand(cmd) {
  if (cmd === "RESET") {
    historyData = [];
    minMassSeen = null;
    lastRecordedSec = -10;
    try { localStorage.removeItem(STORAGE_KEY); } catch (_) {}
    clearLocalDisplays();
  }
  try {
    await fetch(`${ESP32_URL}/api/cmd?c=${encodeURIComponent(cmd)}`, { cache: "no-store" });
    setTimeout(pollEsp32, 200);
  } catch (_) {}
}

function setPeriod(period, btn) {
  activePeriod = period;
  document.querySelectorAll(".softkey[data-period]").forEach(b => b.classList.remove("active"));
  if (btn) btn.classList.add("active");
  document.getElementById("metaPeriod").textContent = period;
}

function getSeries(key) {
  const valid = historyData.filter(p => p[key] !== null && p[key] !== undefined);
  if (!valid.length) return [];
  const win = WINDOW_SEC[activePeriod];
  if (activePeriod === "5M" || activePeriod === "15M" || activePeriod === "60M") {
    const last = valid[valid.length - 1].elapsed_sec;
    return valid.filter(p => p.elapsed_sec >= Math.max(0, last - win));
  }
  return valid;
}

function getAxisWindow(series) {
  if (activePeriod === "144H") {
    return { startSec: 0, spanSec: MAX_RUN_SEC, tickCount: 6 };
  }
  if (activePeriod === "5M" || activePeriod === "15M" || activePeriod === "60M") {
    const win = WINDOW_SEC[activePeriod];
    if (!series.length) {
      return { startSec: 0, spanSec: win, tickCount: 5 };
    }
    const last = series[series.length - 1].elapsed_sec;
    if (last <= win) {
      return { startSec: 0, spanSec: win, tickCount: 5 };
    }
    return { startSec: last - win, spanSec: win, tickCount: 5 };
  }
  if (!series.length) {
    return { startSec: 0, spanSec: 300, tickCount: 5 };
  }
  const startSec = series[0].elapsed_sec;
  const spanSec = Math.max(60, series[series.length - 1].elapsed_sec - startSec);
  return { startSec, spanSec, tickCount: 5 };
}

function drawChart(ch) {
  const canvas = document.getElementById(ch.id);
  const box = canvas.parentElement;
  const w = box.clientWidth, h = box.clientHeight;
  if (w <= 10 || h <= 10) return;

  const dpr = window.devicePixelRatio || 1;
  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
  }

  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const padL = 26;
  const padR = 26;
  const padT = Math.min(24, Math.max(18, Math.floor(h * 0.18)));
  const padB = 18;
  const drawW = Math.max(20, w - padL - padR);
  const drawH = Math.max(12, h - padT - padB);
  const baseY = padT + drawH;

  const series = getSeries(ch.key);
  const { startSec, spanSec, tickCount } = getAxisWindow(series);

  // Horizontal subtle grid lines
  ctx.strokeStyle = "rgba(148,163,184,0.06)";
  ctx.lineWidth = 1;
  for (let i = 0; i <= 3; i++) {
    const gy = padT + (i / 3) * drawH;
    ctx.beginPath();
    ctx.moveTo(padL, gy);
    ctx.lineTo(padL + drawW, gy);
    ctx.stroke();
  }

  // X-axis baseline
  ctx.strokeStyle = "rgba(148,163,184,0.22)";
  ctx.beginPath();
  ctx.moveTo(padL, baseY);
  ctx.lineTo(padL + drawW, baseY);
  ctx.stroke();

  // Vertical grid lines, ticks & Day 0..Day 6 (or time) labels — ALWAYS rendered
  ctx.font = "10px Consolas, monospace";
  ctx.textAlign = "center";
  for (let i = 0; i <= tickCount; i++) {
    const frac = i / tickCount;
    const tx = padL + frac * drawW;
    const tickSec = startSec + frac * spanSec;

    ctx.strokeStyle = "rgba(148,163,184,0.09)";
    ctx.beginPath();
    ctx.moveTo(tx, padT);
    ctx.lineTo(tx, baseY);
    ctx.stroke();

    ctx.strokeStyle = "rgba(148,163,184,0.35)";
    ctx.beginPath();
    ctx.moveTo(tx, baseY);
    ctx.lineTo(tx, baseY + 3);
    ctx.stroke();

    ctx.fillStyle = activePeriod === "144H"
      ? "rgba(203,213,225,0.82)"
      : "rgba(148,163,184,0.78)";
    ctx.fillText(fmtAxisTick(tickSec, activePeriod, spanSec), tx, h - 4);
  }

  if (!connected || !series.length) return;

  const vals = series.map(p => p[ch.key]);
  let min = Math.min(...vals), max = Math.max(...vals);
  if (max - min < ch.span) {
    const mid = (max + min) / 2;
    min = mid - ch.span / 2;
    max = mid + ch.span / 2;
  } else {
    const pad = (max - min) * 0.16;
    min -= pad;
    max += pad;
  }

  const pts = series.map(p => ({
    x: padL + Math.min(1, Math.max(0, (p.elapsed_sec - startSec) / spanSec)) * drawW,
    y: padT + (1 - (p[ch.key] - min) / (max - min)) * drawH,
    val: p[ch.key],
    clock: p.clock,
    hrs: p.elapsed_hours
  }));

  ctx.beginPath();
  pts.forEach((pt, i) => (i === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
  ctx.strokeStyle = ch.color;
  ctx.lineWidth = 2.2;
  ctx.stroke();

  const last = pts[pts.length - 1];
  ctx.fillStyle = ch.color;
  ctx.beginPath();
  ctx.arc(last.x, last.y, 3.5, 0, Math.PI * 2);
  ctx.fill();

  const hover = hoverState[ch.id];
  if (hover) {
    let best = pts[0], bestD = Math.abs(hover.x - pts[0].x);
    for (let i = 1; i < pts.length; i++) {
      const d = Math.abs(hover.x - pts[i].x);
      if (d < bestD) { bestD = d; best = pts[i]; }
    }
    const dayStr = `Day ${(best.hrs / 24).toFixed(2)}`;
    const tip = `${dayStr} • ${best.clock}: ${best.val.toFixed(1)} ${ch.unit}`;
    ctx.font = "bold 11px Consolas, monospace";
    const tw = ctx.measureText(tip).width + 14;
    const bx = Math.min(w - tw - 8, Math.max(8, best.x - tw / 2));
    ctx.fillStyle = "rgba(10,15,24,0.95)";
    ctx.strokeStyle = ch.color;
    ctx.fillRect(bx, 4, tw, 20);
    ctx.strokeRect(bx, 4, tw, 20);
    ctx.fillStyle = "#f1f5f9";
    ctx.textAlign = "center";
    ctx.fillText(tip, bx + tw / 2, 17.5);
  }
}

function animate() {
  CHANNELS.forEach(drawChart);
  requestAnimationFrame(animate);
}

function renderPng(ch, startH, endH) {
  const W = 1200, H = 420, padL = 72, padR = 36, padT = 56, padB = 48;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext("2d");

  ctx.fillStyle = "#06090f";
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = "#1b2536";
  ctx.lineWidth = 1.5;
  ctx.strokeRect(8, 8, W - 16, H - 16);

  ctx.fillStyle = ch.color;
  ctx.font = "bold 16px Consolas, monospace";
  ctx.textAlign = "left";
  ctx.fillText(`${ch.name} (${startH}h – ${endH}h) [${ch.unit}]`, 22, 34);

  // X-axis & vertical grid
  const isFullRun = (startH === 0 && endH === 144);
  const ticks = isFullRun ? 6 : 4;
  ctx.font = "12px Consolas, monospace";
  ctx.textAlign = "center";
  for (let i = 0; i <= ticks; i++) {
    const frac = i / ticks;
    const x = padL + frac * plotW;
    ctx.strokeStyle = "rgba(148,163,184,0.12)";
    ctx.beginPath();
    ctx.moveTo(x, padT);
    ctx.lineTo(x, padT + plotH);
    ctx.stroke();

    ctx.fillStyle = "#cbd5e1";
    const lbl = isFullRun
      ? `Day ${i}`
      : `${Math.round(startH + frac * (endH - startH))}h`;
    ctx.fillText(lbl, x, padT + plotH + 22);
  }

  ctx.strokeStyle = "rgba(148,163,184,0.35)";
  ctx.beginPath();
  ctx.moveTo(padL, padT);
  ctx.lineTo(padL, padT + plotH);
  ctx.lineTo(padL + plotW, padT + plotH);
  ctx.stroke();

  const ptsData = historyData.filter(p =>
    p[ch.key] !== null && p[ch.key] !== undefined &&
    p.elapsed_sec >= startH * 3600 && p.elapsed_sec <= endH * 3600
  );
  if (!ptsData.length) {
    ctx.fillStyle = "#64748b";
    ctx.font = "bold 15px Consolas, monospace";
    ctx.textAlign = "center";
    ctx.fillText("NO DATA IN WINDOW", padL + plotW / 2, padT + plotH / 2);
    return cv.toDataURL("image/png");
  }

  const vals = ptsData.map(p => p[ch.key]);
  let min = Math.min(...vals), max = Math.max(...vals);
  if (max - min < 1) { min -= 1; max += 1; }

  // Y-axis grid & labels
  ctx.textAlign = "right";
  ctx.font = "11px Consolas, monospace";
  for (let i = 0; i <= 4; i++) {
    const frac = i / 4;
    const y = padT + (1 - frac) * plotH;
    const v = min + frac * (max - min);
    ctx.strokeStyle = "rgba(148,163,184,0.08)";
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
    ctx.stroke();
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(v.toFixed(1), padL - 8, y + 4);
  }

  const spanSec = Math.max(1, (endH - startH) * 3600);
  ctx.beginPath();
  ptsData.forEach((p, i) => {
    const x = padL + ((p.elapsed_sec - startH * 3600) / spanSec) * plotW;
    const y = padT + (1 - (p[ch.key] - min) / (max - min)) * plotH;
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  });
  ctx.strokeStyle = ch.color;
  ctx.lineWidth = 2.5;
  ctx.stroke();

  return cv.toDataURL("image/png");
}

function openPngModal() {
  document.getElementById("pngModal").style.display = "flex";
  let tabsHtml = `<button class="tab-btn active" onclick="renderPngTab(0,144,this)">144H (Day 0–6)</button>`;
  for (let d = 1; d <= 6; d++) {
    const s = (d - 1) * 24;
    const e = d * 24;
    tabsHtml += `<button class="tab-btn" onclick="renderPngTab(${s},${e},this)">Day ${d} (${s}–${e}h)</button>`;
  }
  document.getElementById("pngFilterTabs").innerHTML = tabsHtml;
  renderPngTab(0, 144);
}

function renderPngTab(startH, endH, btn) {
  if (btn) {
    document.querySelectorAll("#pngFilterTabs .tab-btn").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
  }
  document.getElementById("pngGridContainer").innerHTML = CHANNELS.map(ch => {
    const url = renderPng(ch, startH, endH);
    return `
      <div style="background:#06090f;border:1px solid #1b2536;padding:8px;border-radius:4px;">
        <img src="${url}" style="width:100%;display:block;" />
        <div style="display:flex;justify-content:space-between;margin-top:6px;font-size:11px;">
          <span>${ch.name} (${startH}h–${endH}h)</span>
          <a href="${url}" download="${ch.name}_${startH}h_${endH}h.png" style="color:#38bdf8;text-decoration:none;">Download PNG</a>
        </div>
      </div>`;
  }).join("");
}

function closePngModal() {
  document.getElementById("pngModal").style.display = "none";
}

function exportCsv() {
  const head = "clock,elapsed_sec,elapsed_hours,mass_g,loss_pct,smart_hum,smart_temp,ctrl_hum,ctrl_temp";
  const rows = historyData.map(p =>
    [p.clock, p.elapsed_sec, p.elapsed_hours, p.mass_g ?? "", p.loss_pct ?? "", p.smart_hum ?? "", p.smart_temp ?? "", p.ctrl_hum ?? "", p.ctrl_temp ?? ""].join(",")
  );
  const blob = new Blob([[head, ...rows].join("\n")], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "grapes_sps_144h.csv";
  a.click();
}

CHANNELS.forEach(ch => {
  const cv = document.getElementById(ch.id);
  cv.addEventListener("mousemove", e => {
    const r = cv.getBoundingClientRect();
    hoverState[ch.id] = { x: e.clientX - r.left, y: e.clientY - r.top };
  });
  cv.addEventListener("mouseleave", () => { hoverState[ch.id] = null; });
});

loadHistory();
updateClock();
setInterval(updateClock, 1000);
pollEsp32();
setInterval(pollEsp32, 1000);
requestAnimationFrame(animate);
