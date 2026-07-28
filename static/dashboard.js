let chart;

function badgeClass(status){
  if(status === "success") return "badge ok";
  if(status === "failed") return "badge fail";
  return "badge run";
}

function fmtDate(iso){
  if(!iso) return "-";
  const d = new Date(iso);
  return d.toLocaleString();
}

async function loadSummary(){
  const r = await fetch("/api/analytics/summary");
  const data = await r.json();

  document.getElementById("kpi-24h").textContent = `${data.migrated_gb_24h} GB`;
  document.getElementById("kpi-30d").textContent = `${data.migrated_gb_30d} GB`;
  document.getElementById("kpi-365d").textContent = `${data.migrated_gb_365d} GB`;
  document.getElementById("kpi-total").textContent = `${data.migrated_gb_total} GB`;
}

async function loadTimeseries(days=30){
  const r = await fetch(`/api/analytics/timeseries?days=${days}`);
  const data = await r.json();

  const ctx = document.getElementById("migrateChart").getContext("2d");
  if(chart) chart.destroy();

  chart = new Chart(ctx, {
    type: "line",
    data: {
      labels: data.labels,
      datasets: [{
        label: "GB migrated",
        data: data.values_gb,
        tension: 0.25,
      }]
    },
    options: {
      responsive: true,
      plugins: {
        legend: { display: false }
      },
      scales: {
        x: { ticks: { maxTicksLimit: 8 } },
        y: { beginAtZero: true }
      }
    }
  });
}

async function loadHistory(){
  const r = await fetch("/api/history?limit=60");
  const data = await r.json();
  const body = document.getElementById("history-body");
  body.innerHTML = "";

  if(!data.items || !data.items.length){
    body.innerHTML = `<div class="muted" style="padding:10px 12px;">No migrations yet.</div>`;
    return;
  }

  data.items.forEach(item => {
    const row = document.createElement("div");
    row.className = "history-row";
    row.innerHTML = `
      <span>${fmtDate(item.created_at)}</span>
      <span><span class="${badgeClass(item.status)}">${item.status}</span></span>
      <span>${item.gb}</span>
      <span>${(item.bucket || "-")}/${(item.key || "")}</span>
      <span title="${item.source || ""}">${(item.source || "-").slice(0, 55)}${(item.source||"").length>55 ? "…" : ""}</span>
    `;
    body.appendChild(row);
  });
}

document.getElementById("btn-refresh-history")?.addEventListener("click", () => {
  loadSummary();
  loadHistory();
});

document.getElementById("chart-days")?.addEventListener("change", (e) => {
  loadTimeseries(parseInt(e.target.value, 10));
});

(async function init(){
  await loadSummary();
  await loadTimeseries(30);
  await loadHistory();
})();
