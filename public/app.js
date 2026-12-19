const COLORS = {
  "airpods": "#0f766e",
  "soldering iron": "#c2410c",
  "arduino nano": "#1d4ed8"
};

let sb = null;
let currentUser = null;
let currentProfile = null;
let modelsList = [];
let historyRows = [];
let lastSingleRecord = null;
let authMode = "login";
let camStream = null;
let camRunning = false;
  camBusy = false;
  latestCamDetections = [];

const $ = (id) => document.getElementById(id);

function showAlert(el, msg, type = "ok") {
  if (!el) return;
  if (!msg) { el.innerHTML = ""; return; }
  el.innerHTML = `<div class="alert alert-${type}">${msg}</div>`;
}

// 1. Initialize Supabase & Models
async function init() {
  try {
    const cfgRes = await fetch("/api/config");
    const cfg = await cfgRes.json();
    sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey);

    const modRes = await fetch("/api/models");
    const modData = await modRes.json();
    modelsList = Array.isArray(modData) ? modData : (modData.models || []);
    populateModelDropdowns();
    renderDashboardModels();

    const { data: { session } } = await sb.auth.getSession();
    if (session?.user) {
      await handleSignedIn(session.user);
    } else {
      handleSignedOut();
    }

    sb.auth.onAuthStateChange(async (_event, session) => {
      if (session?.user) {
        await handleSignedIn(session.user);
      } else {
        handleSignedOut();
      }
    });
  } catch (err) {
    showAlert($("auth-alert"), `Initialization error: ${err.message}`, "error");
  }
}

function populateModelDropdowns() {
  const opts = [`<option value="all">All Listed Detectors (M1 + M2 + M3)</option>`]
    .concat(modelsList.map(m => `<option value="${m.id}">${m.title} (${m.size}px)</option>`))
    .join("");
  $("model-select").innerHTML = opts;
  $("cam-model-select").innerHTML = opts;
}

function renderDashboardModels() {
  $("dash-models-grid").innerHTML = modelsList.map(m => `
    <div class="card" style="margin:0;">
      <strong>${m.title}</strong>
      <div class="muted">Target class: <code>${m.labels.join(", ")}</code></div>
      <div class="muted">Input resolution: ${m.size}×${m.size}</div>
    </div>
  `).join("");
}

// 2. Authentication & Role Guard
$("tab-login-btn").onclick = () => {
  authMode = "login";
  $("register-name-wrap").classList.add("hidden");
  $("auth-submit-btn").textContent = "Sign In";
  $("tab-login-btn").className = "btn btn-sm";
  $("tab-register-btn").className = "btn btn-secondary btn-sm";
};

$("tab-register-btn").onclick = () => {
  authMode = "register";
  $("register-name-wrap").classList.remove("hidden");
  $("auth-submit-btn").textContent = "Create Account";
  $("tab-register-btn").className = "btn btn-sm";
  $("tab-login-btn").className = "btn btn-secondary btn-sm";
};

$("auth-form").onsubmit = async (e) => {
  e.preventDefault();
  showAlert($("auth-alert"), "");
  const email = $("auth-email").value.trim();
  const password = $("auth-password").value;
  const fullName = $("auth-name").value.trim();

  try {
    if (authMode === "register") {
      const { error } = await sb.auth.signUp({
        email,
        password,
        options: { data: { full_name: fullName || email.split("@")[0] } }
      });
      if (error) throw error;
      showAlert($("auth-alert"), "Account created! Signing in...", "ok");
    } else {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
    }
  } catch (err) {
    showAlert($("auth-alert"), err.message, "error");
  }
};

$("logout-btn").onclick = async () => {
  stopCamera();
  await sb.auth.signOut();
};

async function handleSignedIn(user) {
  currentUser = user;
  const { data: profile } = await sb
    .from("profiles")
    .select("*")
    .eq("id", user.id)
    .single();

  if (profile && profile.is_active === false) {
    await sb.auth.signOut();
    showAlert($("auth-alert"), "Your account has been disabled by an administrator.", "error");
    return;
  }

  currentProfile = profile || { role: "user", email: user.email };
  $("auth-section").classList.add("hidden");
  $("app-workspace").classList.remove("hidden");
  $("logout-btn").classList.remove("hidden");
  $("nav-user-email").textContent = currentProfile.email;
  $("nav-role-badge").textContent = currentProfile.role;

  if (currentProfile.role === "admin") {
    $("nav-admin-btn").classList.remove("hidden");
  } else {
    $("nav-admin-btn").classList.add("hidden");
  }

  await refreshHistoryAndStats();
  if (currentProfile.role === "admin") await loadAdminData();
}

function handleSignedOut() {
  currentUser = null;
  currentProfile = null;
  $("auth-section").classList.add("hidden");
  $("app-workspace").classList.add("hidden");
  $("auth-section").classList.remove("hidden");
  $("logout-btn").classList.add("hidden");
  $("nav-admin-btn").classList.add("hidden");
  $("nav-user-email").textContent = "Not signed in";
  $("nav-role-badge").textContent = "Guest";
}

// Navigation Tabs
document.querySelectorAll("#main-nav button").forEach(btn => {
  btn.onclick = () => {
    if (!currentUser) return;
    const tab = btn.dataset.tab;
    if (tab === "admin" && currentProfile?.role !== "admin") return;

    document.querySelectorAll("#main-nav button").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    document.querySelectorAll(".view").forEach(v => v.classList.add("hidden"));
    $(`view-${tab}`).classList.remove("hidden");

    if (tab !== "camera") stopCamera();
    if (tab === "admin") loadAdminData();
  };
});

// 3. Bounding Box Drawing & Class Counting Helpers
function getBoxCoords(d) {
  if (Array.isArray(d.box)) return d.box;
  if (d.box && "left" in d.box && "top" in d.box && "right" in d.box && "bottom" in d.box) {
    return [d.box.left, d.box.top, d.box.right, d.box.bottom];
  }
  if ("left" in d && "top" in d && "right" in d && "bottom" in d) {
    return [d.left, d.top, d.right, d.bottom];
  }
  if ("x1" in d && "y1" in d && "x2" in d && "y2" in d) return [d.x1, d.y1, d.x2, d.y2];
  if ("x" in d && "y" in d && "w" in d && "h" in d) return [d.x, d.y, d.x + d.w, d.y + d.h];
  return [0, 0, 0, 0];
}

function drawDetectionsOnCanvas(canvas, imgSource, detections) {
  const w = imgSource.videoWidth || imgSource.naturalWidth || imgSource.width;
  const h = imgSource.videoHeight || imgSource.naturalHeight || imgSource.height;
  if (!w || !h) return;

  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;

  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(imgSource, 0, 0, w, h);

  const lineW = Math.max(2, Math.min(3, Math.min(w, h) / 240));
  const fontSize = Math.max(12, Math.round(Math.min(w, h) / 38));
  ctx.font = `600 ${fontSize}px system-ui, -apple-system, sans-serif`;

  for (const d of detections) {
    const color = "#e879f9";
    let [x1, y1, x2, y2] = d.box;

    x1 = Math.max(0, Math.min(w, x1));
    y1 = Math.max(0, Math.min(h, y1));
    x2 = Math.max(0, Math.min(w, x2));
    y2 = Math.max(0, Math.min(h, y2));

    const bw = x2 - x1;
    const bh = y2 - y1;
    if (bw <= 2 || bh <= 2) continue;

    ctx.strokeStyle = color;
    ctx.lineWidth = lineW;
    ctx.strokeRect(x1, y1, bw, bh);

    const text = `${d.label} ${Math.round(d.score * 100)}%`;
    const padX = 5;
    const padY = 2;
    const textW = ctx.measureText(text).width + padX * 2;
    const textH = fontSize + padY * 2;
    const ty = y1 - textH >= 0 ? y1 - textH : y1;

    ctx.fillStyle = color;
    ctx.fillRect(x1, ty, textW, textH);
    ctx.fillStyle = "#ffffff";
    ctx.textBaseline = "top";
    ctx.fillText(text, x1 + padX, ty + padY);
  }
}

function countClasses(detections) {
  const counts = {};
  for (const d of detections) {
    counts[d.label] = (counts[d.label] || 0) + 1;
  }
  return counts;
}

function loadImageFile(file) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith("image/")) {
      return reject(new Error("Invalid file type. Please upload a JPG, PNG, or WebP image."));
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Failed to decode image file.")); };
    img.src = url;
  });
}

function ensureImageElement(source) {
  if (source instanceof HTMLImageElement) return Promise.resolve(source);
  const c = document.createElement("canvas");
  c.width = source.videoWidth || source.width;
  c.height = source.videoHeight || source.height;
  c.getContext("2d").drawImage(source, 0, 0, c.width, c.height);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.src = c.toDataURL("image/jpeg", 0.9);
  });
}

async function runSelectedModels(imgSource, modelId, conf) {
  const photo = imgSource;
  const chosen = modelId === "all" ? modelsList : modelsList.filter(m => m.id === modelId);
  let allDets = [];
  let totalMs = 0;

  for (const m of chosen) {
    const t0 = performance.now();
    const rawDets = await Detector.run(photo, m, conf);
    totalMs += performance.now() - t0;

    const normalized = (rawDets || []).map(d => ({
      label: d.label || m.labels[d.cls ?? 0] || m.id,
      score: d.score,
      box: getBoxCoords(d),
      modelId: m.id,
      modelTitle: m.title
    }));
    allDets = allDets.concat(normalized);
  }
  allDets.sort((a, b) => b.score - a.score);
  return { detections: allDets, inferenceMs: Math.round(totalMs) };
}

async function saveDetectionToDb({ modelId, sourceType, fileName, conf, inferenceMs, detections }) {
  if (!currentUser) return null;
  const modelTitle = modelId === "all"
    ? "All Listed Detectors"
    : (modelsList.find(m => m.id === modelId)?.title || modelId);
  const classCounts = countClasses(detections);

  const { data, error } = await sb.from("detections").insert({
    user_id: currentUser.id,
    model_id: modelId,
    model_title: modelTitle,
    source_type: sourceType,
    file_name: fileName || "webcam-snapshot.png",
    confidence_threshold: conf,
    inference_ms: inferenceMs,
    total_objects: detections.length,
    class_counts: classCounts,
    detections_json: detections
  }).select().single();

  if (error) {
    console.error("Supabase insert error:", error);
    showAlert($("detect-alert"), `Database save warning: ${error.message}`, "error");
    return null;
  }
  await refreshHistoryAndStats();
  return data;
}

// 4. Single & Batch Image Detection
$("conf-slider").oninput = (e) => { $("conf-val").textContent = `${e.target.value}%`; };

$("run-single-btn").onclick = async () => {
  showAlert($("detect-alert"), "");
  $("batch-results-wrap").classList.add("hidden");
  const file = $("single-file").files[0];
  if (!file) return showAlert($("detect-alert"), "Please choose an image file first.", "error");

  const btn = $("run-single-btn");
  btn.disabled = true;
  btn.textContent = "Running ONNX...";

  try {
    const img = await loadImageFile(file);
    const modelId = $("model-select").value;
    const conf = Number($("conf-slider").value) / 100;
    const { detections, inferenceMs } = await runSelectedModels(img, modelId, conf);

    drawDetectionsOnCanvas($("detect-canvas"), img, detections);
    $("inference-time-badge").textContent = `Inference: ${inferenceMs} ms`;
    $("download-png-btn").disabled = false;

    const counts = countClasses(detections);
    const countEntries = Object.entries(counts);
    $("class-counts-box").innerHTML = countEntries.length
      ? `<strong>Per-Class Object Count:</strong> ` +
        countEntries.map(([k, v]) => `<span class="badge" style="background:#185c3b;color:#fff;margin-right:6px;">${k}: ${v}</span>`).join("")
      : "";

    if (detections.length === 0) {
      showAlert($("detect-alert"), "No object detected above the current confidence threshold. Try lowering the threshold or switching detectors.", "warn");
      $("detect-tbody").innerHTML = `<tr><td colspan="4" class="muted">No objects detected.</td></tr>`;
    } else {
      showAlert($("detect-alert"), `Detected ${detections.length} object(s) in ${inferenceMs} ms.`, "ok");
      $("detect-tbody").innerHTML = detections.map(d => `
        <tr>
          <td><strong>${d.label}</strong></td>
          <td>${d.modelTitle}</td>
          <td>${Math.round(d.score * 100)}%</td>
          <td>[${d.box.map(n => Math.round(n)).join(", ")}]</td>
        </tr>
      `).join("");
    }

    lastSingleRecord = await saveDetectionToDb({
      modelId, sourceType: "upload", fileName: file.name, conf, inferenceMs, detections
    });
    $("report-wrong-btn").disabled = !lastSingleRecord;
  } catch (err) {
    showAlert($("detect-alert"), err.message, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "Detect Single Photo";
  }
};

$("run-batch-btn").onclick = async () => {
  showAlert($("detect-alert"), "");
  const files = Array.from($("batch-files").files || []);
  if (!files.length) return showAlert($("detect-alert"), "Select two or more images under Batch Multi-Image Upload first.", "error");

  const btn = $("run-batch-btn");
  btn.disabled = true;
  btn.textContent = "Processing Batch...";
  $("batch-results-wrap").classList.remove("hidden");
  $("batch-grid").innerHTML = "";

  const modelId = $("model-select").value;
  const conf = Number($("conf-slider").value) / 100;
  const tempCanvas = document.createElement("canvas");
  let processed = 0;

  try {
    for (const file of files) {
      const img = await loadImageFile(file);
      const { detections, inferenceMs } = await runSelectedModels(img, modelId, conf);
      drawDetectionsOnCanvas(tempCanvas, img, detections);
      const dataUrl = tempCanvas.toDataURL("image/png");
      const counts = countClasses(detections);
      const summary = Object.entries(counts).map(([k, v]) => `${k} (${v})`).join(", ") || "No object detected";

      $("batch-grid").innerHTML += `
        <div class="batch-item">
          <img src="${dataUrl}" alt="${file.name}" />
          <div style="margin-top:6px;font-weight:600;font-size:0.88rem;">${file.name}</div>
          <div class="muted">${summary} • ${inferenceMs} ms</div>
        </div>
      `;

      await saveDetectionToDb({
        modelId, sourceType: "batch", fileName: file.name, conf, inferenceMs, detections
      });
      processed++;
    }
    showAlert($("detect-alert"), `Batch complete: processed and saved ${processed} image(s).`, "ok");
  } catch (err) {
    showAlert($("detect-alert"), `Batch stopped: ${err.message}`, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "Run Batch";
  }
};

// Download Annotated Image
$("download-png-btn").onclick = () => {
  const link = document.createElement("a");
  link.download = `annotated-${Date.now()}.png`;
  link.href = $("detect-canvas").toDataURL("image/png");
  link.click();
};

// 5. Live Webcam Detection
$("cam-conf-slider").oninput = (e) => { $("cam-conf-val").textContent = `${e.target.value}%`; };

$("cam-start-btn").onclick = async () => {
  showAlert($("cam-alert"), "");
  try {
    camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
    const video = $("cam-video");
    video.srcObject = camStream;
    await video.play();
    camRunning = true;
    $("cam-start-btn").disabled = true;
    $("cam-stop-btn").disabled = false;
    $("cam-snap-btn").disabled = false;
    requestAnimationFrame(webcamLoop);
  } catch (err) {
    showAlert($("cam-alert"), `Camera access failed: ${err.message}. Check browser permissions or device availability.`, "error");
  }
};

function stopCamera() {
  camRunning = false;
  if (camStream) {
    camStream.getTracks().forEach(t => t.stop());
    camStream = null;
  }
  if ($("cam-start-btn")) {
    $("cam-start-btn").disabled = false;
    $("cam-stop-btn").disabled = true;
    $("cam-snap-btn").disabled = true;
  }
}

$("cam-stop-btn").onclick = () => {
  stopCamera();
  $("cam-stats").textContent = "Camera stopped.";
};

let camBusy = false;
let latestCamDetections = [];
let latestCamMs = 0;

async function webcamLoop() {
  if (!camRunning) return;
  const video = $("cam-video");
  if (video.readyState >= 2) {
    // 1. Always render live video + latest boxes at full webcam FPS
    drawDetectionsOnCanvas($("cam-canvas"), video, latestCamDetections);

    // 2. Run AI in the background without freezing the video feed
    if (!camBusy) {
      camBusy = true;
      const modelId = $("cam-model-select").value;
      const conf = Number($("cam-conf-slider").value) / 100;
      runSelectedModels(video, modelId, conf)
        .then(({ detections, inferenceMs }) => {
          latestCamDetections = detections;
          latestCamMs = inferenceMs;
          const counts = countClasses(detections);
          const summary = Object.entries(counts).map(([k, v]) => `${k}: ${v}`).join(" | ") || "No object detected";
          $("cam-stats").textContent = `Live Inference: ${latestCamMs} ms • ${summary}`;
        })
        .catch(() => {})
        .finally(() => {
          camBusy = false;
        });
    }
  }
  if (camRunning) requestAnimationFrame(webcamLoop);
}

$("cam-snap-btn").onclick = async () => {
  const video = $("cam-video");
  const modelId = $("cam-model-select").value;
  const conf = Number($("cam-conf-slider").value) / 100;
  const { detections, inferenceMs } = await runSelectedModels(video, modelId, conf);
  await saveDetectionToDb({
    modelId, sourceType: "camera", fileName: `webcam-${new Date().toISOString().slice(0,19)}.png`,
    conf, inferenceMs, detections
  });
  showAlert($("cam-alert"), "Webcam snapshot detection saved to History!", "ok");
};

// 6. History, Search/Filter, Delete & Export
async function refreshHistoryAndStats() {
  if (!currentUser) return;
  const { data, error } = await sb
    .from("detections")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(200);

  if (error) return;
  historyRows = data || [];

  const totalRuns = historyRows.length;
  const totalObjs = historyRows.reduce((acc, r) => acc + (r.total_objects || 0), 0);
  const avgMs = totalRuns
    ? Math.round(historyRows.reduce((acc, r) => acc + Number(r.inference_ms || 0), 0) / totalRuns)
    : 0;

  $("dash-total-runs").textContent = totalRuns;
  $("dash-total-objects").textContent = totalObjs;
  $("dash-avg-ms").textContent = `${avgMs} ms`;

  renderHistoryTable();
  renderAnalyticsCharts();
}

function getFilteredHistory() {
  const q = $("filter-search").value.trim().toLowerCase();
  const model = $("filter-model").value;
  const dateStr = $("filter-date").value;

  return historyRows.filter(r => {
    if (model && r.model_id !== model) return false;
    if (dateStr && !r.created_at.startsWith(dateStr)) return false;
    if (q) {
      const hay = `${r.file_name || ""} ${r.model_title || ""} ${JSON.stringify(r.class_counts || {})}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

["filter-search", "filter-model", "filter-date"].forEach(id => {
  $(id).oninput = renderHistoryTable;
});

function renderHistoryTable() {
  const rows = getFilteredHistory();
  if (!rows.length) {
    $("history-tbody").innerHTML = `<tr><td colspan="7" class="muted">No matching detection records found.</td></tr>`;
    return;
  }
  $("history-tbody").innerHTML = rows.map(r => {
    const countsText = Object.entries(r.class_counts || {})
      .map(([k, v]) => `${k}: ${v}`).join(", ") || "0 objects";
    return `
      <tr>
        <td>${new Date(r.created_at).toLocaleString()}</td>
        <td><span class="badge" style="background:#e6ece9;color:#16241d;">${r.source_type}</span></td>
        <td>${r.file_name || "—"}</td>
        <td>${r.model_title}</td>
        <td>${countsText}</td>
        <td>${r.inference_ms} ms</td>
        <td>
          <button class="btn btn-secondary btn-sm" onclick="window.openFeedback('${r.id}')">Feedback</button>
          <button class="btn btn-danger btn-sm" onclick="window.deleteDetection('${r.id}')">Delete</button>
        </td>
      </tr>
    `;
  }).join("");
}

window.deleteDetection = async (id) => {
  if (!confirm("Delete this detection record permanently?")) return;
  await sb.from("detections").delete().eq("id", id);
  await refreshHistoryAndStats();
};

// Export CSV & Printable PDF Report
$("export-csv-btn").onclick = () => {
  const rows = getFilteredHistory();
  const header = ["id", "created_at", "source_type", "file_name", "model_title", "confidence_threshold", "inference_ms", "total_objects", "class_counts"];
  const lines = [header.join(",")].concat(rows.map(r => [
    r.id,
    `"${r.created_at}"`,
    r.source_type,
    `"${(r.file_name || "").replace(/"/g, '""')}"`,
    `"${r.model_title}"`,
    r.confidence_threshold,
    r.inference_ms,
    r.total_objects,
    `"${JSON.stringify(r.class_counts || {}).replace(/"/g, '""')}"`
  ].join(",")));

  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `detection-report-${new Date().toISOString().slice(0,10)}.csv`;
  link.click();
};

$("export-pdf-btn").onclick = () => {
  const rows = getFilteredHistory();
  const win = window.open("", "_blank");
  win.document.write(`
    <html><head><title>Object Detection Report</title>
    <style>body{font-family:sans-serif;padding:20px;}table{width:100%;border-collapse:collapse;margin-top:14px;}th,td{border:1px solid #ccc;padding:8px;text-align:left;font-size:12px;}</style>
    </head><body>
    <h2>YOLOv11n Object Detection Summary Report</h2>
    <p>Generated: ${new Date().toLocaleString()} • User: ${currentProfile?.email || ""} • Records: ${rows.length}</p>
    <table><thead><tr><th>Date</th><th>Source</th><th>File</th><th>Model</th><th>Detections</th><th>Latency</th></tr></thead><tbody>
    ${rows.map(r => `<tr><td>${new Date(r.created_at).toLocaleString()}</td><td>${r.source_type}</td><td>${r.file_name || "—"}</td><td>${r.model_title}</td><td>${JSON.stringify(r.class_counts)}</td><td>${r.inference_ms} ms</td></tr>`).join("")}
    </tbody></table>
    <script>window.onload=()=>{window.print();}</script>
    </body></html>
  `);
  win.document.close();
};

// Analytics Charts
function renderBarGroup(containerId, mapObj) {
  const entries = Object.entries(mapObj);
  const el = $(containerId);
  if (!entries.length) {
    el.innerHTML = `<p class="muted">Run detections to populate analytics charts.</p>`;
    return;
  }
  const maxVal = Math.max(...entries.map(([, v]) => v), 1);
  el.innerHTML = entries.map(([label, val]) => `
    <div class="bar-row">
      <div class="bar-label">${label}</div>
      <div class="bar-track"><div class="bar-fill" style="width:${Math.round((val / maxVal) * 100)}%"></div></div>
      <div style="width:45px;text-align:right;font-weight:600;">${val}</div>
    </div>
  `).join("");
}

function renderAnalyticsCharts() {
  const classTotals = {};
  const modelTotals = {};
  const dateTotals = {};

  for (const r of historyRows) {
    modelTotals[r.model_title] = (modelTotals[r.model_title] || 0) + 1;
    const day = r.created_at.slice(0, 10);
    dateTotals[day] = (dateTotals[day] || 0) + (r.total_objects || 0);
    for (const [cls, cnt] of Object.entries(r.class_counts || {})) {
      classTotals[cls] = (classTotals[cls] || 0) + Number(cnt);
    }
  }
  renderBarGroup("chart-classes", classTotals);
  renderBarGroup("chart-models", modelTotals);
  renderBarGroup("chart-dates", dateTotals);
}

// Incorrect Detection Feedback
window.openFeedback = (detectionId) => {
  $("fb-detection-id").value = detectionId;
  $("feedback-modal").classList.remove("hidden");
};

$("report-wrong-btn").onclick = () => {
  if (lastSingleRecord?.id) window.openFeedback(lastSingleRecord.id);
};

$("fb-cancel-btn").onclick = () => { $("feedback-modal").classList.add("hidden"); };

$("feedback-form").onsubmit = async (e) => {
  e.preventDefault();
  const { error } = await sb.from("feedback").insert({
    detection_id: $("fb-detection-id").value,
    user_id: currentUser.id,
    issue_type: $("fb-issue").value,
    expected_class: $("fb-expected").value,
    notes: $("fb-notes").value.trim()
  });
  $("feedback-modal").classList.add("hidden");
  $("fb-notes").value = "";
  if (error) alert(`Failed to submit feedback: ${error.message}`);
  else alert("Feedback saved to database!");
};

// Admin User & Feedback Management
async function loadAdminData() {
  if (currentProfile?.role !== "admin") return;

  const { data: users } = await sb.from("profiles").select("*").order("created_at", { ascending: true });
  $("admin-users-tbody").innerHTML = (users || []).map(u => `
    <tr>
      <td>${u.full_name || "—"}</td>
      <td>${u.email}</td>
      <td><strong>${u.role}</strong></td>
      <td>${u.is_active ? "Active" : "Disabled"}</td>
      <td>${new Date(u.created_at).toLocaleDateString()}</td>
      <td>
        <button class="btn btn-secondary btn-sm" onclick="window.toggleUserRole('${u.id}', '${u.role}')">
          Make ${u.role === "admin" ? "User" : "Admin"}
        </button>
        <button class="btn btn-danger btn-sm" onclick="window.toggleUserActive('${u.id}', ${u.is_active})">
          ${u.is_active ? "Disable" : "Enable"}
        </button>
      </td>
    </tr>
  `).join("");

  const { data: fbs } = await sb.from("feedback").select("*").order("created_at", { ascending: false });
  $("admin-feedback-tbody").innerHTML = (fbs || []).map(f => `
    <tr>
      <td>${new Date(f.created_at).toLocaleString()}</td>
      <td>${f.issue_type}</td>
      <td><code>${f.expected_class || "—"}</code></td>
      <td>${f.notes || "—"}</td>
      <td>${f.status}</td>
      <td>
        ${f.status === "open"
          ? `<button class="btn btn-sm" onclick="window.markFeedbackReviewed('${f.id}')">Mark Reviewed</button>`
          : "Done"}
      </td>
    </tr>
  `).join("");
}

window.toggleUserRole = async (id, currentRole) => {
  const nextRole = currentRole === "admin" ? "user" : "admin";
  await sb.from("profiles").update({ role: nextRole }).eq("id", id);
  await loadAdminData();
};

window.toggleUserActive = async (id, isActive) => {
  await sb.from("profiles").update({ is_active: !isActive }).eq("id", id);
  await loadAdminData();
};

window.markFeedbackReviewed = async (id) => {
  await sb.from("feedback").update({ status: "reviewed" }).eq("id", id);
  await loadAdminData();
};

init();