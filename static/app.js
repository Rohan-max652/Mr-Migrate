// -------------------- Local Storage Keys --------------------
const LS_AWS = "mr_migrate_aws_auth_v1";
const LS_TOUR_SKIP = "mr_migrate_tour_skip_v1";
const LS_TOUR_IDX = "mr_migrate_tour_idx_v1";

// -------------------- Views --------------------
const landingView = document.getElementById("landing-view");
const appView = document.getElementById("app-view");

const btnGetStarted = document.getElementById("btn-get-started");
const btnGetStartedTop = document.getElementById("btn-get-started-top");
const btnGetStartedBottom = document.getElementById("btn-get-started-bottom");
const btnBackLanding = document.getElementById("btn-back-landing");
const btnClearAuth = document.getElementById("btn-clear-auth");
const btnRefresh = document.getElementById("btn-refresh");

// -------------------- App Elements --------------------
const step1El = document.getElementById("step-1");
const step2El = document.getElementById("step-2");
const step3El = document.getElementById("step-3");

const stepIndicator1 = document.getElementById("step-indicator-1");
const stepIndicator2 = document.getElementById("step-indicator-2");
const stepIndicator3 = document.getElementById("step-indicator-3");

const errorAlert = document.getElementById("alert-error");
const successAlert = document.getElementById("alert-success");

const azureSasInput = document.getElementById("azure-sas-input");
const sasPreview = document.getElementById("sas-preview");

const awsAccessKeyInput = document.getElementById("aws-access-key");
const awsSecretKeyInput = document.getElementById("aws-secret-key");
const awsRegionInput = document.getElementById("aws-region");

const bucketListEl = document.getElementById("bucket-list");
const objectsBodyEl = document.getElementById("objects-body");
const pathIndicator = document.getElementById("path-indicator");

const newBucketNameInput = document.getElementById("new-bucket-name");
const newFolderNameInput = document.getElementById("new-folder-name");
const destinationKeyInput = document.getElementById("destination-key");

const btnToStep2 = document.getElementById("btn-to-step-2");
const btnBackTo1 = document.getElementById("btn-back-to-1");
const btnConnectAws = document.getElementById("btn-connect-aws");
const btnBackTo2 = document.getElementById("btn-back-to-2");
const btnCreateBucket = document.getElementById("btn-create-bucket");
const btnCreateFolder = document.getElementById("btn-create-folder");
const btnTransfer = document.getElementById("btn-transfer");

const progressContainer = document.getElementById("progress-container");
const progressBar = document.getElementById("progress-bar");
const progressText = document.getElementById("progress-text");

// Search/sort
const objectsSearch = document.getElementById("objects-search");
const objectsSort = document.getElementById("objects-sort");

// Demo box
const demoBox = document.getElementById("demo-box");
const demoText = document.getElementById("demo-text");
const demoNext = document.getElementById("demo-next");
const demoSkip = document.getElementById("demo-skip");

// -------------------- State --------------------
let currentStep = 1;
let azureSasUrl = "";
let awsAccessKeyId = "";
let awsSecretAccessKey = "";
let awsRegion = "";
let selectedBucket = null;
let currentPrefix = "";

// latest loaded items
let latestFolders = []; // {name, prefix}
let latestFiles = [];   // {key, name, size}

let progressInterval = null;

// -------------------- Guided Tour --------------------
const TOUR = {
  step1: [
    "Paste the generated <b>Azure Blob SAS URL</b> here.",
    "Click <b>Next</b> to continue to AWS authentication.",
  ],
  step2: [
    "Enter your <b>AWS Access Key ID</b>, <b>Secret Access Key</b>, and <b>Region</b>.",
    "Click <b>Verify & Load Buckets</b> to validate credentials and load your buckets.",
    "Your authentication is saved <b>in your browser</b> so you don’t need to re-enter every time.",
  ],
  step3: [
    "Select a bucket on the left to browse.",
    "Need a new bucket? Type a globally-unique name and click <b>Create</b>.",
    "Folders work like Windows: click 📁 to go inside, and use ⬆ to go back.",
    "To create a folder in the current location, type a name and click <b>Create Folder</b>.",
    "Enter a destination file name and click <b>Transfer</b>. If you’re inside a folder, it uploads into that folder.",
  ],
};

// -------------------- Utilities --------------------
function setTheme(theme) {
  document.body.classList.remove("landing-theme", "app-theme");
  document.body.classList.add(theme);
}

function showLanding() {
  landingView.classList.remove("hidden");
  appView.classList.add("hidden");
  setTheme("landing-theme");
  window.location.hash = "";
}

function showApp() {
  landingView.classList.add("hidden");
  appView.classList.remove("hidden");
  setTheme("app-theme");
  window.location.hash = "#app";
  maybeShowTour();
}

function showError(message) {
  errorAlert.textContent = message;
  errorAlert.classList.remove("hidden");
  successAlert.classList.add("hidden");
}

function showSuccess(message) {
  successAlert.textContent = message;
  successAlert.classList.remove("hidden");
  errorAlert.classList.add("hidden");
}

function clearMessages() {
  errorAlert.classList.add("hidden");
  successAlert.classList.add("hidden");
}

function updateStepUI() {
  step1El.classList.add("hidden");
  step2El.classList.add("hidden");
  step3El.classList.add("hidden");

  stepIndicator1.classList.remove("active");
  stepIndicator2.classList.remove("active");
  stepIndicator3.classList.remove("active");

  if (currentStep === 1) {
    step1El.classList.remove("hidden");
    stepIndicator1.classList.add("active");
  } else if (currentStep === 2) {
    step2El.classList.remove("hidden");
    stepIndicator2.classList.add("active");
  } else {
    step3El.classList.remove("hidden");
    stepIndicator3.classList.add("active");
  }

  maybeShowTour();
}

async function callApi(endpoint, payload) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || "Something went wrong.");
  }
  return data;
}

function getAwsPayload(extra = {}) {
  if (!awsAccessKeyId || !awsSecretAccessKey || !awsRegion) {
    throw new Error("AWS credentials are missing. Please enter them in Step 2.");
  }
  return { awsAccessKeyId, awsSecretAccessKey, awsRegion, ...extra };
}

// -------------------- LocalStorage (AWS only) --------------------
function saveAwsToBrowser() {
  localStorage.setItem(
    LS_AWS,
    JSON.stringify({
      awsAccessKeyId,
      awsSecretAccessKey,
      awsRegion,
      savedAt: new Date().toISOString(),
    })
  );
}

function loadAwsFromBrowser() {
  try {
    const raw = localStorage.getItem(LS_AWS);
    if (!raw) return false;
    const obj = JSON.parse(raw);

    awsAccessKeyId = obj.awsAccessKeyId || "";
    awsSecretAccessKey = obj.awsSecretAccessKey || "";
    awsRegion = obj.awsRegion || "";

    awsAccessKeyInput.value = awsAccessKeyId;
    awsSecretKeyInput.value = awsSecretAccessKey;
    awsRegionInput.value = awsRegion;

    return !!(awsAccessKeyId && awsSecretAccessKey && awsRegion);
  } catch {
    return false;
  }
}

function clearSavedAuth() {
  localStorage.removeItem(LS_AWS);
  awsAccessKeyId = "";
  awsSecretAccessKey = "";
  awsRegion = "";
  awsAccessKeyInput.value = "";
  awsSecretKeyInput.value = "";
  awsRegionInput.value = "";
  showSuccess("Saved authentication cleared from your browser.");
}

// -------------------- Tour --------------------
function getTourState(key) {
  try {
    return JSON.parse(localStorage.getItem(key)) || {};
  } catch {
    return {};
  }
}
function setTourState(key, valueObj) {
  localStorage.setItem(key, JSON.stringify(valueObj));
}
function currentTourKey() {
  return currentStep === 1 ? "step1" : currentStep === 2 ? "step2" : "step3";
}
function maybeShowTour() {
  if (appView.classList.contains("hidden")) return;
  const stepKey = currentTourKey();
  const skipState = getTourState(LS_TOUR_SKIP);
  if (skipState[stepKey]) {
    demoBox.classList.add("hidden");
    return;
  }
  const idxState = getTourState(LS_TOUR_IDX);
  const idx = typeof idxState[stepKey] === "number" ? idxState[stepKey] : 0;
  showTourStep(stepKey, idx);
}
function showTourStep(stepKey, idx) {
  const steps = TOUR[stepKey] || [];
  if (!steps.length) {
    demoBox.classList.add("hidden");
    return;
  }
  const safeIdx = Math.min(idx, steps.length - 1);
  demoText.innerHTML = steps[safeIdx];
  demoBox.classList.remove("hidden");

  const idxState = getTourState(LS_TOUR_IDX);
  idxState[stepKey] = safeIdx;
  setTourState(LS_TOUR_IDX, idxState);

  demoNext.textContent = safeIdx === steps.length - 1 ? "Done" : "Next";
}
demoNext.addEventListener("click", () => {
  const stepKey = currentTourKey();
  const steps = TOUR[stepKey] || [];
  const idxState = getTourState(LS_TOUR_IDX);
  const idx = typeof idxState[stepKey] === "number" ? idxState[stepKey] : 0;

  if (idx >= steps.length - 1) {
    const skipState = getTourState(LS_TOUR_SKIP);
    skipState[stepKey] = true;
    setTourState(LS_TOUR_SKIP, skipState);
    demoBox.classList.add("hidden");
    return;
  }
  showTourStep(stepKey, idx + 1);
});
demoSkip.addEventListener("click", () => {
  const stepKey = currentTourKey();
  const skipState = getTourState(LS_TOUR_SKIP);
  skipState[stepKey] = true;
  setTourState(LS_TOUR_SKIP, skipState);
  demoBox.classList.add("hidden");
});

// -------------------- Transfer Progress UI --------------------
function startProgress() {
  progressContainer.classList.remove("hidden");
  let percent = 8;
  progressBar.style.width = percent + "%";
  progressText.textContent = "Starting transfer...";

  progressInterval = setInterval(() => {
    if (percent < 92) {
      percent += 6;
      progressBar.style.width = percent + "%";
      progressText.textContent = `Transferring... ${percent}%`;
    }
  }, 280);
}

function finishProgress(success) {
  if (progressInterval) clearInterval(progressInterval);
  progressBar.style.width = "100%";
  progressText.textContent = success ? "Transfer complete (100%)" : "Transfer failed";
  setTimeout(() => {
    progressContainer.classList.add("hidden");
    progressBar.style.width = "0%";
  }, success ? 1400 : 2200);
}

// -------------------- Buckets --------------------
async function loadBuckets() {
  const payload = getAwsPayload();
  const data = await callApi("/api/list-buckets", payload);
  const buckets = data.buckets || [];

  bucketListEl.innerHTML = "";
  if (!buckets.length) {
    bucketListEl.innerHTML = '<p class="muted">No buckets found.</p>';
    return;
  }

  buckets.forEach((b) => {
    const div = document.createElement("div");
    div.className = "bucket-item" + (b.name === selectedBucket ? " selected" : "");
    div.textContent = b.name;

    div.addEventListener("click", () => {
      selectedBucket = b.name;
      currentPrefix = "";
      highlightSelectedBucket();
      loadObjects(selectedBucket).catch((err) => showError(err.message));
    });

    bucketListEl.appendChild(div);
  });

  highlightSelectedBucket();
}

function highlightSelectedBucket() {
  document.querySelectorAll(".bucket-item").forEach((el) => el.classList.remove("selected"));
  if (!selectedBucket) return;
  document.querySelectorAll(".bucket-item").forEach((el) => {
    if (el.textContent === selectedBucket) el.classList.add("selected");
  });
}

// -------------------- Objects (File Manager) --------------------
function updatePathIndicator() {
  const nice = currentPrefix ? `/${currentPrefix}` : "/";
  pathIndicator.textContent = `Path: ${nice}`;
}

function goUpOneLevel() {
  if (!currentPrefix) return;
  let prefix = currentPrefix.endsWith("/") ? currentPrefix.slice(0, -1) : currentPrefix;
  const idx = prefix.lastIndexOf("/");
  currentPrefix = idx === -1 ? "" : prefix.substring(0, idx + 1);
  loadObjects(selectedBucket).catch((err) => showError(err.message));
}

function renderObjects() {
  updatePathIndicator();

  const q = (objectsSearch?.value || "").trim().toLowerCase();
  const sortMode = objectsSort?.value || "name_asc";

  let folders = [...latestFolders];
  let files = [...latestFiles];

  if (q) {
    folders = folders.filter((f) => f.name.toLowerCase().includes(q));
    files = files.filter((f) => f.name.toLowerCase().includes(q));
  }

  // sort
  folders.sort((a, b) => a.name.localeCompare(b.name));
  const fileSorter = {
    name_asc: (a, b) => a.name.localeCompare(b.name),
    name_desc: (a, b) => b.name.localeCompare(a.name),
    size_desc: (a, b) => (b.size || 0) - (a.size || 0) || a.name.localeCompare(b.name),
    size_asc: (a, b) => (a.size || 0) - (b.size || 0) || a.name.localeCompare(b.name),
  }[sortMode] || ((a, b) => a.name.localeCompare(b.name));
  files.sort(fileSorter);

  objectsBodyEl.innerHTML = "";

  // up one level
  if (currentPrefix) {
    const upRow = document.createElement("div");
    upRow.className = "objects-row folder";
    upRow.innerHTML = `
      <span class="namecell"><span class="icon folder">⬆</span>.. (Up one level)</span>
      <span class="right">-</span>
    `;
    upRow.addEventListener("click", () => goUpOneLevel());
    objectsBodyEl.appendChild(upRow);
  }

  // folders
  folders.forEach((folder) => {
    const row = document.createElement("div");
    row.className = "objects-row folder";
    row.innerHTML = `
      <span class="namecell"><span class="icon folder">📁</span>${folder.name}</span>
      <span class="right">-</span>
    `;
    row.addEventListener("click", () => {
      currentPrefix = folder.prefix; // backend already returns correct prefix
      loadObjects(selectedBucket).catch((err) => showError(err.message));
    });
    objectsBodyEl.appendChild(row);
  });

  // files
  files.forEach((file) => {
    const sizeMB = (file.size / (1024 * 1024)).toFixed(2);
    const row = document.createElement("div");
    row.className = "objects-row";
    row.innerHTML = `
      <span class="namecell"><span class="icon file">📄</span>${file.name}</span>
      <span class="right">${sizeMB}</span>
    `;
    objectsBodyEl.appendChild(row);
  });

  if (!currentPrefix && folders.length === 0 && files.length === 0) {
    objectsBodyEl.innerHTML = '<p class="muted">No objects found in this bucket.</p>';
  }
}

async function loadObjects(bucketName) {
  const payload = getAwsPayload({ bucketName, prefix: currentPrefix });
  const data = await callApi("/api/list-objects", payload);

  latestFolders = data.folders || [];
  latestFiles = data.files || [];

  // keep prefix consistent with backend normalization
  currentPrefix = data.prefix || currentPrefix || "";

  renderObjects();
}

objectsSearch?.addEventListener("input", () => renderObjects());
objectsSort?.addEventListener("change", () => renderObjects());

// -------------------- Steps --------------------
// Step 1 → Step 2
btnToStep2.addEventListener("click", () => {
  clearMessages();
  const value = azureSasInput.value.trim();
  if (!value) return showError("Please provide a valid Azure Blob SAS URL.");

  azureSasUrl = value;
  sasPreview.textContent = value;

  currentStep = 2;
  updateStepUI();
});

// Step 2 Back
btnBackTo1.addEventListener("click", () => {
  clearMessages();
  currentStep = 1;
  updateStepUI();
});

// Step 3 Back
btnBackTo2.addEventListener("click", () => {
  clearMessages();
  currentStep = 2;
  updateStepUI();
});

// Verify AWS + Load buckets
btnConnectAws.addEventListener("click", async () => {
  clearMessages();

  awsAccessKeyId = awsAccessKeyInput.value.trim();
  awsSecretAccessKey = awsSecretKeyInput.value.trim();
  awsRegion = awsRegionInput.value.trim();

  if (!awsAccessKeyId || !awsSecretAccessKey || !awsRegion) {
    return showError("AWS Access Key, Secret Key, and Region are required.");
  }

  try {
    await loadBuckets();
    saveAwsToBrowser();
    showSuccess("AWS verified. Buckets loaded. Authentication saved in browser.");
    currentStep = 3;
    updateStepUI();
  } catch (err) {
    showError(err.message);
  }
});

// Create bucket
btnCreateBucket.addEventListener("click", async () => {
  clearMessages();
  const name = newBucketNameInput.value.trim();
  if (!name) return showError("Please enter a bucket name.");

  try {
    const payload = getAwsPayload({ bucketName: name });
    const data = await callApi("/api/create-bucket", payload);
    showSuccess(data.message || "Bucket created.");
    newBucketNameInput.value = "";

    selectedBucket = name;
    currentPrefix = "";
    await loadBuckets();
    await loadObjects(selectedBucket);
  } catch (err) {
    showError(err.message);
  }
});

// Create folder
btnCreateFolder.addEventListener("click", async () => {
  clearMessages();
  if (!selectedBucket) return showError("Please select a bucket first.");

  const folderName = newFolderNameInput.value.trim();
  if (!folderName) return showError("Please enter a folder name.");

  try {
    const payload = getAwsPayload({ bucketName: selectedBucket, folderName, prefix: currentPrefix });
    const data = await callApi("/api/create-folder", payload);
    showSuccess(data.message || "Folder created.");
    newFolderNameInput.value = "";
    await loadObjects(selectedBucket);
  } catch (err) {
    showError(err.message);
  }
});

// Transfer
btnTransfer.addEventListener("click", async () => {
  clearMessages();
  if (!azureSasUrl) return showError("Azure SAS URL missing. Go back to Step 1.");
  if (!selectedBucket) return showError("Select a destination bucket first.");

  const fileName = destinationKeyInput.value.trim();
  if (!fileName) return showError("Please enter destination file name.");

  let finalKey = fileName;
  // if user is inside a folder and fileName doesn't include path, place into folder
  if (!fileName.includes("/") && currentPrefix) finalKey = currentPrefix + fileName;

  try {
    startProgress();
    const payload = getAwsPayload({ blobSasUrl: azureSasUrl, bucketName: selectedBucket, s3Key: finalKey });
    const data = await callApi("/api/transfer", payload);
    finishProgress(true);
    showSuccess(data.message || "File transferred.");
    await loadObjects(selectedBucket);
  } catch (err) {
    finishProgress(false);
    showError(err.message);
  }
});

// -------------------- Navigation --------------------
// IMPORTANT: Always start at Step 1 when user enters the app
function goToApp() {
  showApp();
  clearMessages();

  // Always start at Step 1
  currentStep = 1;

  // Never cache SAS URL: clear it whenever app opens
  azureSasUrl = "";
  azureSasInput.value = "";
  sasPreview.textContent = "Not provided (paste in Step 1)";
  destinationKeyInput.value = "";

  // Keep AWS saved creds (do NOT wipe them)
  loadAwsFromBrowser();

  // reset browsing state
  selectedBucket = null;
  currentPrefix = "";
  latestFolders = [];
  latestFiles = [];
  bucketListEl.innerHTML = '<p class="muted">No buckets loaded yet.</p>';
  objectsBodyEl.innerHTML = '<p class="muted">Select a bucket to view its contents.</p>';

  updateStepUI();
}

[btnGetStarted, btnGetStartedTop, btnGetStartedBottom].forEach((btn) => {
  btn?.addEventListener("click", () => goToApp());
});

btnBackLanding?.addEventListener("click", () => {
  // treat as "quit" behavior
  showLanding();
});

btnClearAuth?.addEventListener("click", () => clearSavedAuth());

// Refresh button: reload buckets + objects
btnRefresh?.addEventListener("click", async () => {
  clearMessages();
  try {
    if (!awsAccessKeyId || !awsSecretAccessKey || !awsRegion) {
      showError("No saved AWS auth. Go to Step 2.");
      currentStep = 2;
      updateStepUI();
      return;
    }
    await loadBuckets();
    if (selectedBucket) await loadObjects(selectedBucket);
    showSuccess("Refreshed.");
  } catch (err) {
    showError(err.message);
  }
});

// -------------------- Boot --------------------
(function init() {
  // Do NOT auto-open app; landing first
  showLanding();
})();
