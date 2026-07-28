const LS_AWS = "mr_migrate_aws_auth_v2";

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
const btnClearAuth = document.getElementById("btn-clear-auth");

const progressContainer = document.getElementById("progress-container");
const progressBar = document.getElementById("progress-bar");
const progressText = document.getElementById("progress-text");

const objectsSearch = document.getElementById("objects-search");
const objectsSort = document.getElementById("objects-sort");

let currentStep = 1;
let azureSasUrl = "";
let awsAccessKeyId = "";
let awsSecretAccessKey = "";
let awsRegion = "";
let selectedBucket = null;
let currentPrefix = "";
let latestFolders = [];
let latestFiles = [];
let progressInterval = null;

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
}

async function callApi(endpoint, payload) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Something went wrong.");
  return data;
}

function saveAwsToBrowser() {
  localStorage.setItem(
    LS_AWS,
    JSON.stringify({ awsAccessKeyId, awsSecretAccessKey, awsRegion, savedAt: new Date().toISOString() })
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
  showSuccess("Saved AWS auth cleared from your browser.");
}

function getAwsPayload(extra = {}) {
  if (!awsAccessKeyId || !awsSecretAccessKey || !awsRegion) {
    throw new Error("AWS credentials are missing. Please enter them in Step 2.");
  }
  return { awsAccessKeyId, awsSecretAccessKey, awsRegion, ...extra };
}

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

  folders.sort((a, b) => a.name.localeCompare(b.name));
  const fileSorter = {
    name_asc: (a, b) => a.name.localeCompare(b.name),
    name_desc: (a, b) => b.name.localeCompare(a.name),
    size_desc: (a, b) => (b.size || 0) - (a.size || 0) || a.name.localeCompare(b.name),
    size_asc: (a, b) => (a.size || 0) - (b.size || 0) || a.name.localeCompare(b.name),
  }[sortMode] || ((a, b) => a.name.localeCompare(b.name));
  files.sort(fileSorter);

  objectsBodyEl.innerHTML = "";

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

  folders.forEach((folder) => {
    const row = document.createElement("div");
    row.className = "objects-row folder";
    row.innerHTML = `
      <span class="namecell"><span class="icon folder">📁</span>${folder.name}</span>
      <span class="right">-</span>
    `;
    row.addEventListener("click", () => {
      currentPrefix = folder.prefix;
      loadObjects(selectedBucket).catch((err) => showError(err.message));
    });
    objectsBodyEl.appendChild(row);
  });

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
  currentPrefix = data.prefix || currentPrefix || "";
  renderObjects();
}

objectsSearch?.addEventListener("input", () => renderObjects());
objectsSort?.addEventListener("change", () => renderObjects());

btnToStep2.addEventListener("click", () => {
  clearMessages();
  const value = azureSasInput.value.trim();
  if (!value) return showError("Please provide a valid Azure Blob SAS URL.");
  azureSasUrl = value;
  sasPreview.textContent = value;
  currentStep = 2;
  updateStepUI();
});

btnBackTo1.addEventListener("click", () => {
  clearMessages();
  currentStep = 1;
  updateStepUI();
});

btnBackTo2.addEventListener("click", () => {
  clearMessages();
  currentStep = 2;
  updateStepUI();
});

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
    showSuccess("AWS verified. Buckets loaded. Auth saved in browser.");
    currentStep = 3;
    updateStepUI();
  } catch (err) {
    showError(err.message);
  }
});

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

btnTransfer.addEventListener("click", async () => {
  clearMessages();
  if (!azureSasUrl) return showError("Azure SAS URL missing. Go back to Step 1.");
  if (!selectedBucket) return showError("Select a destination bucket first.");

  const fileName = destinationKeyInput.value.trim();
  if (!fileName) return showError("Please enter destination file name.");

  let finalKey = fileName;
  if (!fileName.includes("/") && currentPrefix) finalKey = currentPrefix + fileName;

  try {
    startProgress();
    const payload = getAwsPayload({
      blobSasUrl: azureSasUrl,
      bucketName: selectedBucket,
      s3Key: finalKey,
    });
    const data = await callApi("/api/transfer", payload);
    finishProgress(true);
    showSuccess(data.message || "File transferred.");
    await loadObjects(selectedBucket);
  } catch (err) {
    finishProgress(false);
    showError(err.message);
  }
});

btnClearAuth?.addEventListener("click", () => clearSavedAuth());

// Always start at Step 1 when page opens
(function init(){
  currentStep = 1;
  azureSasUrl = "";
  if (azureSasInput) azureSasInput.value = "";
  if (sasPreview) sasPreview.textContent = "Not provided (go back to Step 1)";
  if (destinationKeyInput) destinationKeyInput.value = "";

  loadAwsFromBrowser();
  updateStepUI();
})();
