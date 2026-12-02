const $ = (selector, root = document) => root.querySelector(selector);
const attendanceView = $("#attendance-view");
const adminView = $("#admin-view");
const attendanceNav = $("#attendance-nav");
const adminNav = $("#admin-nav");
const toast = $("#toast");
let currentForm = { people: [], fields: [], rules: null, schedules: [] };
let lockedScheduleId = null;
let personShiftRequest = 0;
let cameraStream = null;
let cameraFacingMode = "environment";
let capturedPhoto = null;
let photoPreviewUrl = null;
let adminData = null;
let toastTimer;
let monthlyReportSequence = 0;
let calendarRequestSequence = 0;
let employeeCalendar = null;
let recordsOffset = 0;
let recordsLoaded = false;
let recordsHasMore = false;
let recordsLoading = false;
let recordsRequestSequence = 0;
let correctionHistorySequence = 0;
let themePreference = document.documentElement.dataset.themePreference || "system";
const systemColorScheme = window.matchMedia("(prefers-color-scheme: dark)");

function applyThemePreference(preference) {
  const isDark = preference === "dark" ||
    preference === "system" && systemColorScheme.matches;
  document.documentElement.dataset.themePreference = preference;
  document.documentElement.dataset.theme = isDark ? "dark" : "light";
  const themeColor = $('meta[name="theme-color"]');
  if (themeColor) themeColor.content = isDark ? "#111814" : "#f5f7f4";

  const themeToggle = $("#theme-toggle");
  const labels = { system: "Ikuti perangkat", light: "Terang", dark: "Gelap" };
  themeToggle.textContent = preference === "system" ? "◐" : preference === "dark" ? "☀" : "☾";
  themeToggle.title = `Tema: ${labels[preference]}. Klik untuk mengganti.`;
  themeToggle.setAttribute("aria-label", themeToggle.title);
}

function beginButtonLoading(button, label) {
  if (!button || button.dataset.loading === "true") return () => {};
  const originalContent = button.innerHTML;
  const wasDisabled = button.disabled;
  button.dataset.loading = "true";
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  button.innerHTML = `<span class="loading-spinner" aria-hidden="true"></span><span>${label}</span>`;
  return () => {
    if (!button.isConnected) return;
    button.innerHTML = originalContent;
    button.disabled = wasDisabled;
    button.removeAttribute("aria-busy");
    delete button.dataset.loading;
  };
}

function loadingMessage(message) {
  return `<p class="loading-message" role="status"><span class="loading-spinner" aria-hidden="true"></span><span>${escapeHtml(message)}</span></p>`;
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers: options.body instanceof FormData
      ? options.headers
      : { "Content-Type": "application/json", ...options.headers }
  });
  const body = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(body?.error || (response.status === 401 ? "Silakan masuk sebagai admin." : "Permintaan tidak berhasil."));
    error.status = response.status;
    throw error;
  }
  return body;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function showToast(message, isError = false) {
  toast.textContent = message;
  toast.className = `toast${isError ? " toast-error" : ""}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add("hidden"), 3600);
}

applyThemePreference(themePreference);

$("#theme-toggle").addEventListener("click", () => {
  const nextPreference = { system: "light", light: "dark", dark: "system" }[themePreference];
  themePreference = nextPreference;
  applyThemePreference(themePreference);
  try {
    localStorage.setItem("myhadir-theme", themePreference);
  } catch (error) {
    console.warn("Unable to save theme preference:", error);
    showToast("Tema berubah, tetapi preferensi tidak dapat disimpan di browser.", true);
  }
});

const updateSystemTheme = () => {
  if (themePreference === "system") applyThemePreference("system");
};
if (typeof systemColorScheme.addEventListener === "function") {
  systemColorScheme.addEventListener("change", updateSystemTheme);
} else {
  systemColorScheme.addListener(updateSystemTheme);
}

function setView(view) {
  const isAdmin = view === "admin";
  attendanceView.classList.toggle("hidden", isAdmin);
  adminView.classList.toggle("hidden", !isAdmin);
  attendanceNav.classList.toggle("active", !isAdmin);
  adminNav.classList.toggle("active", isAdmin);
  if (isAdmin) {
    window.location.hash = "admin";
    openAdmin();
  } else {
    window.history.replaceState(null, "", window.location.pathname);
    loadForm().catch(error => showToast(error.message, true));
  }
}

function renderCustomInput(field) {
  const id = `custom-${field.id}`;
  const requirement = field.required
    ? '<span class="required-star">*</span><span class="optional-label">Wajib diisi</span>'
    : '<span class="optional-label">Opsional</span>';
  const requiredAttribute = field.required ? " required" : "";
  const label = `<label class="field-label" for="${id}">${escapeHtml(field.label)} ${requirement}</label>`;
  if (field.type === "select") {
    const choices = field.options.map(option => `<option value="${escapeHtml(option)}">${escapeHtml(option)}</option>`).join("");
    return `${label}<div class="select-wrap"><select id="${id}" data-field-id="${field.id}"${requiredAttribute}><option value="">Pilih opsi</option>${choices}</select><span class="select-chevron" aria-hidden="true">⌄</span></div>`;
  }
  if (field.type === "checkbox") {
    return `<label class="checkbox-field custom-checkbox" for="${id}"><input id="${id}" type="checkbox" data-field-id="${field.id}"${requiredAttribute}><span>${escapeHtml(field.label)}</span>${field.required ? '<span class="checkbox-requirement">Wajib</span>' : ""}</label>`;
  }
  return `${label}<input id="${id}" type="${escapeHtml(field.type)}" data-field-id="${field.id}"${requiredAttribute} ${field.type === "number" ? 'step="any"' : ""} placeholder="${field.type === "text" ? "Isi " + escapeHtml(field.label.toLowerCase()) : ""}">`;
}

async function loadForm() {
  const form = $("#attendance-form");
  const stopButtonLoading = beginButtonLoading($(".submit-button", form), "Memuat formulir");
  form.setAttribute("aria-busy", "true");
  try {
    currentForm = await api("/api/form");
    const select = $("#person-select");
    select.innerHTML = `<option value="">Pilih namamu</option>${currentForm.people.map(person =>
      `<option value="${escapeHtml(person.name)}">${escapeHtml(person.name)}</option>`
    ).join("")}`;
    const scheduleSelect = $("#schedule-select");
    scheduleSelect.innerHTML = `<option value="">Pilih shift hari ini</option>${currentForm.schedules.map(schedule =>
      `<option value="${escapeHtml(schedule.id)}">${escapeHtml(schedule.label)} (${escapeHtml(schedule.startTime)}–${escapeHtml(schedule.endTime)})</option>`
    ).join("")}`;
    $("#custom-fields").innerHTML = currentForm.fields.map(renderCustomInput).join("");
    lockedScheduleId = null;
    await updateAttendanceScheduleHint();
    if (!currentForm.people.length) {
      select.disabled = true;
      select.innerHTML = `<option value="">Nama belum ditambahkan oleh admin</option>`;
      if (!$(".inline-hint")) {
        const hint = document.createElement("p");
        hint.className = "inline-hint";
        hint.innerHTML = 'Belum ada nama. Minta admin menambahkan nama lewat <button type="button" data-open-admin>panel admin</button>.';
        select.closest(".select-wrap").after(hint);
      }
    } else {
      select.disabled = false;
      $(".inline-hint")?.remove();
    }
  } finally {
    form.removeAttribute("aria-busy");
    stopButtonLoading();
  }
}

async function updateAttendanceScheduleHint() {
  const selectedName = $("#person-select").value;
  const scheduleSelect = $("#schedule-select");
  const requestId = ++personShiftRequest;
  lockedScheduleId = null;
  scheduleSelect.disabled = false;
  scheduleSelect.value = "";
  if (!selectedName) {
    $("#attendance-rules-hint").textContent = `Pilih nama dan shift yang sedang dijalani hari ini. Kedatangan awal tetap diterima; lebih dari ${currentForm.rules.earlyLimitMinutes} menit sebelum jam masuk dihitung sebagai nilai plus.`;
    return;
  }
  try {
    const result = await api(`/api/attendance/shift?name=${encodeURIComponent(selectedName)}`);
    if (requestId !== personShiftRequest) return;
    lockedScheduleId = result.scheduleId;
  } catch (error) {
    if (requestId !== personShiftRequest) return;
    $("#attendance-rules-hint").textContent = error.message;
    return;
  }
  const schedule = currentForm.schedules.find(candidate => candidate.id === lockedScheduleId);
  if (lockedScheduleId && !schedule) {
    $("#attendance-rules-hint").textContent = "Shift absensi hari ini tidak ditemukan. Hubungi admin.";
    return;
  }
  if (schedule) {
    scheduleSelect.value = schedule.id;
    scheduleSelect.disabled = true;
  } else {
    scheduleSelect.value = "";
  }
  const tolerance = currentForm.rules.toleranceMinutes;
  $("#attendance-rules-hint").textContent = schedule
    ? `Shift hari ini terkunci: ${schedule.label} (${schedule.startTime}–${schedule.endTime}). Kedatangan awal tetap diterima; lebih dari ${currentForm.rules.earlyLimitMinutes} menit sebelum jam masuk dihitung sebagai nilai plus. Gunakan shift yang sama untuk absensi berikutnya.`
    : `Pilih shift yang sedang dijalani hari ini. Kedatangan awal tetap diterima; lebih dari ${currentForm.rules.earlyLimitMinutes} menit sebelum jam masuk dihitung sebagai nilai plus. Toleransi terlambat ${tolerance} menit.`;
}

function renderAuth(configured) {
  const title = configured ? "Masuk ke panel admin" : "Siapkan akun admin";
  const subtitle = configured
    ? "Pengaturan dan analisis hanya tersedia untuk admin."
    : "Buat akun admin pertama sebelum membagikan tautan absensi.";
  $("#admin-auth").innerHTML = `
    <section class="auth-card">
      <span class="step-label">AREA TERBATAS <span>ADMIN</span></span>
      <div class="auth-symbol" aria-hidden="true">⌑</div>
      <h1>${title}</h1>
      <p>${subtitle}</p>
      <form id="${configured ? "admin-login-form" : "admin-setup-form"}" class="stacked-form">
        <label class="field-label" for="admin-username">Username</label>
        <input id="admin-username" name="username" autocomplete="username" minlength="3" maxlength="40" required>
        <label class="field-label" for="admin-password">${configured ? "Kata sandi" : "Buat kata sandi"}</label>
        <div class="password-input-wrap"><input id="admin-password" name="password" type="password" autocomplete="${configured ? "current-password" : "new-password"}" ${configured ? "" : 'minlength="12"'} required>
          <button class="password-toggle" data-password-toggle="admin-password" type="button" aria-pressed="false">Lihat</button>
        </div>
        ${configured ? "" : '<p class="form-hint">Gunakan minimal 12 karakter. Simpan dengan aman; akun ini tidak memiliki fitur pemulihan otomatis.</p>'}
        <button class="button button-primary" type="submit">${configured ? "Masuk ke panel" : "Buat akun admin"} <span aria-hidden="true">→</span></button>
        <div class="auth-error" id="auth-error" role="alert"></div>
      </form>
    </section>`;
}

function renderAdminError(error) {
  $("#admin-auth").innerHTML = `
    <section class="auth-card">
      <span class="step-label">AREA TERBATAS <span>ADMIN</span></span>
      <div class="auth-symbol" aria-hidden="true">!</div>
      <h1>Panel admin belum dapat dimuat.</h1>
      <p>Periksa koneksi API Netlify, environment variables Supabase, dan apakah skema database sudah dijalankan.</p>
      <div class="auth-error" role="alert">${escapeHtml(error.message)}${error.status ? ` (HTTP ${error.status})` : ""}</div>
      <button class="button button-primary" data-retry-admin type="button">Coba lagi <span aria-hidden="true">→</span></button>
    </section>`;
}

async function openAdmin() {
  adminData = null;
  const auth = $("#admin-auth");
  $("#admin-dashboard").classList.add("hidden");
  auth.classList.remove("hidden");
  auth.setAttribute("aria-busy", "true");
  auth.innerHTML = `<section class="auth-card admin-loading-card">
    <span class="step-label">AREA TERBATAS <span>ADMIN</span></span>
    <h1>Memuat panel admin</h1>
    ${loadingMessage("Memeriksa sesi dan memuat data…")}
  </section>`;
  try {
    const data = await api("/api/admin/data");
    adminData = data;
    renderDashboard(data);
    auth.classList.add("hidden");
    $("#admin-dashboard").classList.remove("hidden");
  } catch (error) {
    if (error.status !== 401) {
      renderAdminError(error);
      showToast(error.message, true);
      return;
    }
    try {
      const status = await api("/api/admin/status");
      renderAuth(status.configured);
    } catch (statusError) {
      renderAdminError(statusError);
      showToast(statusError.message, true);
    }
  } finally {
    auth.removeAttribute("aria-busy");
  }
}

function renderRecord(record) {
  const values = record.values || {};
  const custom = Object.entries(values).map(([label, value]) =>
    `<span class="record-extra"><b>${escapeHtml(label)}:</b> ${escapeHtml(value === "true" ? "Ya" : value === "false" ? "Tidak" : value)}</span>`
  ).join("");
  const photo = record.hasPhoto
    ? `<a class="photo-link" href="/api/admin/attendance/${record.id}/photo" target="_blank" rel="noopener">Lihat foto ↗</a>`
    : `<span class="muted-cell">—</span>`;
  const attendanceType = record.type === "pulang" ? "Pulang" : "Datang";
  const correctionButton = adminData.currentUser.role === "master" ||
      adminData.currentUser.permissions.includes("correct_attendance")
    ? `<button class="record-correction-button" type="button" data-correct-record="${record.id}" data-type="${record.type}" data-schedule-id="${escapeHtml(record.scheduleId)}" data-schedule-label="${escapeHtml(record.scheduleLabel)}" data-schedule-start="${escapeHtml(record.scheduleStartTime)}" data-schedule-end="${escapeHtml(record.scheduleEndTime)}" data-created-at="${escapeHtml(record.createdAt)}" data-note="${escapeHtml(record.note)}" data-name="${escapeHtml(record.name)}">Koreksi</button>`
    : "";
  return `<tr>
    <td><span class="record-date">${escapeHtml(formatDate(record.createdAt))}</span><span class="record-time">${escapeHtml(formatTime(record.createdAt))}</span></td>
    <td><strong class="record-name record-name--${escapeHtml(record.status.color)}">${escapeHtml(record.name)}</strong><span class="record-type record-type--${escapeHtml(record.status.color)}">${attendanceType} · ${escapeHtml(record.status.label)}</span><span class="record-schedule">${escapeHtml(record.scheduleLabel)} (${escapeHtml(record.scheduleStartTime)}–${escapeHtml(record.scheduleEndTime)})</span>${correctionButton}</td>
    <td><span class="record-note">${escapeHtml(record.note || "—")}</span>${custom}</td>
    <td>${photo}</td>
  </tr>`;
}

function formatCorrectionValues(values) {
  const attendanceType = values.attendanceType === "pulang" ? "Pulang" : "Datang";
  const timestamp = new Date(values.createdAt);
  const dateTime = Number.isFinite(timestamp.getTime())
    ? `${formatDate(timestamp)} ${formatTime(timestamp)}`
    : "Waktu tidak valid";
  const schedule = values.scheduleLabel
    ? ` · Shift: ${values.scheduleLabel} (${values.scheduleStartTime}–${values.scheduleEndTime})`
    : "";
  return `${attendanceType} · ${dateTime}${schedule} · Keterangan: ${values.note || "—"}`;
}

function renderCorrectionHistory(corrections) {
  if (!corrections.length) return '<p class="form-hint">Belum ada riwayat koreksi.</p>';
  return `<ol class="correction-history-list">${corrections.map(entry => `
    <li>
      <p><strong>${escapeHtml(entry.admin_username)}</strong> · ${escapeHtml(formatDate(entry.created_at))} ${escapeHtml(formatTime(entry.created_at))}</p>
      <p><span class="correction-history-label">Sebelum:</span> ${escapeHtml(formatCorrectionValues(entry.old_values))}</p>
      <p><span class="correction-history-label">Sesudah:</span> ${escapeHtml(formatCorrectionValues(entry.new_values))}</p>
      <p><span class="correction-history-label">Alasan:</span> ${escapeHtml(entry.reason)}</p>
    </li>`).join("")}</ol>`;
}

function renderDashboard(data) {
  recordsRequestSequence += 1;
  calendarRequestSequence += 1;
  employeeCalendar = null;
  recordsOffset = 0;
  recordsLoaded = false;
  recordsHasMore = false;
  recordsLoading = false;
  const days = data.dailyCounts || [];
  const maxCount = Math.max(1, ...days.map(day => day.count));
  const fieldTypes = { text: "Teks", number: "Angka", date: "Tanggal", select: "Pilihan", checkbox: "Centang" };
  const currentMonth = data.today.slice(0, 7);
  const rules = data.rules;
  const currentUser = data.currentUser;
  const isMaster = currentUser.role === "master";
  const canViewReports = currentUser.permissions.includes("view_reports");
  const canManageSettings = isMaster || currentUser.permissions.includes("manage_settings");
  const canCorrectAttendance = isMaster || currentUser.permissions.includes("correct_attendance");
  const canOpenAnalysis = canViewReports || canCorrectAttendance;
  const userPermissions = [
    ["view_reports", "Melihat dashboard, riwayat, dan rekap"],
    ["manage_settings", "Mengelola karyawan, formulir, jadwal, dan aturan absensi"],
    ["correct_attendance", "Mengoreksi catatan absensi"]
  ];
  const usersMarkup = isMaster ? `
    <section class="panel-card settings-card admin-users-card">
      <div class="panel-title"><div><span class="step-label">AKSES PENGGUNA</span><h2>Kelola user admin</h2></div><span class="settings-count">${data.users.length} user</span></div>
      <p class="settings-description">User baru secara default mendapat semua izin. Hanya master dapat menambah user, mengatur izin, dan mengganti password user.</p>
      <form id="add-admin-user-form" class="admin-user-create-form">
        <label class="field-label" for="new-admin-username">Username</label>
        <input id="new-admin-username" name="username" minlength="3" maxlength="40" autocomplete="off" required>
        <label class="field-label" for="new-admin-password">Password awal (minimal 12 karakter)</label>
        <input id="new-admin-password" name="password" type="password" minlength="12" maxlength="200" autocomplete="new-password" required>
        <fieldset class="permission-options"><legend>Izin awal user</legend>
          <label><input type="checkbox" name="permissions" value="view_reports" checked> Melihat dashboard, riwayat, dan rekap</label>
          <label><input type="checkbox" name="permissions" value="manage_settings" checked> Mengelola karyawan, formulir, jadwal, dan aturan</label>
          <label><input type="checkbox" name="permissions" value="correct_attendance" checked> Mengoreksi absensi</label>
        </fieldset>
        <button class="button button-primary" type="submit">Tambah user</button>
      </form>
      <div class="admin-user-list">${data.users.map(user => user.role === "master" ? `
        <article class="admin-user-row">
          <div class="admin-user-heading"><strong>${escapeHtml(user.username)}</strong><span class="admin-role-badge">Master</span><span class="settings-count">Semua izin</span></div>
          <p class="form-hint">Akun utama dengan akses penuh.</p>
        </article>` : `
        <article class="admin-user-row">
          <div class="admin-user-heading"><strong>${escapeHtml(user.username)}</strong><span class="admin-role-badge">User</span></div>
          <form class="user-permissions-form" data-user-id="${escapeHtml(user.id)}">
            <fieldset class="permission-options"><legend>Izin user</legend>
              ${userPermissions.map(([permission, label]) => `<label><input type="checkbox" name="permissions" value="${permission}"${user.permissions.includes(permission) ? " checked" : ""}> ${label}</label>`).join("")}
            </fieldset>
            <button class="button button-secondary" type="submit">Simpan izin</button>
          </form>
          <form class="user-reset-password-form" data-user-id="${escapeHtml(user.id)}">
            <label class="field-label" for="reset-password-${escapeHtml(user.id)}">Password baru (minimal 12 karakter)</label>
            <input id="reset-password-${escapeHtml(user.id)}" name="newPassword" type="password" minlength="12" maxlength="200" autocomplete="new-password" required>
            <button class="button button-secondary" type="submit">Ganti password</button>
            <button class="button button-quiet user-delete-button" data-delete-admin-user="${escapeHtml(user.id)}" type="button">Hapus user</button>
          </form>
        </article>`).join("")}</div>
    </section>` : "";
  $("#admin-dashboard").innerHTML = `
    <div class="admin-heading">
      <div>
        <div class="eyebrow"><span class="live-dot"></span> RUANG ADMIN</div>
        <h1>Ringkasan absensi<span class="brand-period">.</span></h1>
        <p class="hero-copy">Pantau kehadiran dan kelola formulir dari satu tempat.</p>
      </div>
      <button class="button button-quiet" id="logout-button" type="button">Keluar <span aria-hidden="true">↗</span></button>
    </div>
    <div class="admin-tabs" role="tablist">
      ${canOpenAnalysis ? '<button class="admin-tab active" data-admin-tab="analysis" type="button">Analisis &amp; riwayat</button>' : ""}
      ${canOpenAnalysis ? '<button class="admin-tab" data-admin-tab="calendar" type="button">Kalender karyawan</button>' : ""}
      ${canManageSettings ? `<button class="admin-tab${canOpenAnalysis ? "" : " active"}" data-admin-tab="settings" type="button">Pengaturan formulir</button>` : ""}
    </div>
    ${canOpenAnalysis ? `<section id="calendar-panel" class="admin-panel hidden">
      <section class="panel-card attendance-calendar-card">
        <div class="panel-title calendar-heading">
          <div><span class="step-label">KALENDER PER KARYAWAN</span><h2>Kalender absensi</h2></div>
        </div>
        <p class="settings-description">Pilih karyawan dan bulan untuk melihat status harian. Tanggal tanpa catatan pada hari yang sudah berlalu dihitung tidak masuk/libur. Pengurangan jatah libur tetap dilakukan manual saat rekap.</p>
        <form id="attendance-calendar-form" class="calendar-filters">
          <label class="records-filter-label" for="calendar-person">
            Nama karyawan
            <select id="calendar-person" name="employeeName" required>
            <option value="">${data.people.length ? "Pilih karyawan" : "Belum ada karyawan"}</option>
              ${data.people.map(person => `<option value="${escapeHtml(person.name)}">${escapeHtml(person.name)}</option>`).join("")}
            </select>
          </label>
          <label class="records-filter-label" for="calendar-month">
            Bulan
            <input id="calendar-month" name="month" type="month" value="${currentMonth}" max="${currentMonth}" required>
          </label>
          <button class="button button-secondary" type="submit">Tampilkan kalender</button>
        </form>
        <div class="calendar-legend" aria-label="Legenda status kalender absensi">
          <span class="records-legend-title">Indikator:</span>
          <span class="records-legend-item"><i class="calendar-legend-swatch calendar-legend--ontime"></i>Hadir</span>
          <span class="records-legend-item"><i class="calendar-legend-swatch calendar-legend--early"></i>Nilai plus</span>
          <span class="records-legend-item"><i class="calendar-legend-swatch calendar-legend--late"></i>Terlambat</span>
          <span class="records-legend-item"><i class="calendar-legend-swatch calendar-legend--absent"></i>Tidak masuk/libur</span>
          <span class="records-legend-item"><i class="calendar-legend-swatch calendar-legend--overtime"></i>Potensi lembur</span>
          <span class="records-legend-item"><i class="calendar-legend-swatch calendar-legend--incomplete"></i>Absensi belum lengkap</span>
          <span class="records-legend-item"><i class="calendar-legend-swatch calendar-legend--neutral"></i>Belum dinilai</span>
        </div>
        <div id="calendar-summary" class="calendar-summary" aria-live="polite"></div>
        <div id="attendance-calendar" class="attendance-calendar" aria-live="polite">
          <p class="empty-cell calendar-placeholder">Pilih karyawan dan bulan, lalu tampilkan kalender.</p>
        </div>
        <section id="calendar-day-detail" class="calendar-day-detail hidden" aria-live="polite"></section>
      </section>
    </section>` : ""}
    <section id="analysis-panel" class="admin-panel">
      ${canViewReports ? `<div class="stats-grid">
        <article class="stat-card"><span>Total absensi</span><strong>${data.stats.total.toLocaleString("id-ID")}</strong><small>Semua waktu</small></article>
        <article class="stat-card stat-highlight"><span>Hari ini</span><strong>${data.stats.today.toLocaleString("id-ID")}</strong><small>Absensi masuk hari ini</small></article>
        <article class="stat-card"><span>7 hari terakhir</span><strong>${data.stats.lastSevenDays.toLocaleString("id-ID")}</strong><small>Termasuk hari ini</small></article>
      </div>
      <div class="analysis-grid">
        <section class="panel-card">
          <div class="panel-title"><div><span class="step-label">TREN KEHADIRAN</span><h2>7 hari terakhir</h2></div><span class="chart-unit">jumlah</span></div>
          <div class="bar-chart">${days.map(day => `<div class="bar-column"><span class="bar-value">${day.count}</span><div class="bar-track"><div class="bar-fill" style="height:${Math.max(4, day.count / maxCount * 100)}%"></div></div><span class="bar-label">${escapeHtml(formatShortDate(day.date))}</span></div>`).join("")}</div>
        </section>
        <section class="panel-card quick-info">
          <span class="step-label">FORMULIR AKTIF</span>
          <strong>${data.people.length} <span>nama</span></strong>
          <p>${canManageSettings ? `${data.fields.length} kolom tambahan tersedia di formulir absensi.` : "Laporan kehadiran sesuai izin akun ini."}</p>
          ${canManageSettings ? '<button class="text-button" data-admin-tab="settings" type="button">Kelola formulir <span aria-hidden="true">→</span></button>' : ""}
        </section>
      </div>
      <section class="panel-card monthly-report-card">
        <div class="panel-title monthly-report-heading">
          <div><span class="step-label">REKAP PER KARYAWAN</span><h2>Rekap kehadiran bulanan</h2></div>
          <label class="month-picker-label" for="summary-month">Pilih bulan<input id="summary-month" type="month" value="${currentMonth}" max="${currentMonth}" required></label>
        </div>
        <p id="monthly-report-note" class="settings-description">Ringkasan keterlambatan, kedatangan awal, pulang terlambat, dan hari tanpa kehadiran.</p>
        <div id="monthly-report-content" class="table-scroll"><p class="empty-cell">Memuat rekap bulanan…</p></div>
      </section>` : ""}
      ${canViewReports || canCorrectAttendance ? `<section class="panel-card records-card">
        <div class="panel-title records-title"><div><span class="step-label">AKTIVITAS TERBARU</span><h2>Riwayat absensi</h2></div><span id="records-count" class="records-count">Belum dimuat</span></div>
        <div class="records-filters">
          <label class="records-filter-label" for="records-person-filter">Nama karyawan
            <select id="records-person-filter"><option value="">Semua karyawan</option>${data.people.map(person =>
              `<option value="${escapeHtml(person.name)}">${escapeHtml(person.name)}</option>`
            ).join("")}</select>
          </label>
          <label class="records-filter-label" for="records-date-filter">Tanggal
            <input id="records-date-filter" type="date">
          </label>
        </div>
        <div class="records-legend" aria-label="Legenda status absensi">
          <span class="records-legend-title">Warna status:</span>
          <span class="records-legend-item"><i class="records-legend-swatch record-status--ontime"></i>Tepat waktu</span>
          <span class="records-legend-item"><i class="records-legend-swatch record-status--early"></i>Nilai plus (lebih awal dari ambang)</span>
          <span class="records-legend-item"><i class="records-legend-swatch record-status--late"></i>Terlambat / pulang terlambat</span>
          <span class="records-legend-item"><i class="records-legend-swatch record-status--absent"></i>Tidak masuk (melewati batas terlambat)</span>
        </div>
        <div class="records-controls">
          <p id="records-feedback" class="form-hint" role="status" aria-live="polite">Riwayat hanya dimuat saat diminta.</p>
          <button id="load-records-button" class="button button-secondary" type="button">Muat riwayat</button>
        </div>
        <div class="table-scroll"><table><thead><tr><th>Waktu</th><th>Nama / jenis</th><th>Keterangan &amp; kolom</th><th>Foto</th></tr></thead>
          <tbody id="records-table-body"><tr><td colspan="4" class="empty-cell">Klik “Muat riwayat” untuk menampilkan catatan.</td></tr></tbody>
        </table></div>
        ${canCorrectAttendance ? `<section id="correction-panel" class="correction-panel hidden" aria-labelledby="correction-title">
          <div class="correction-panel-heading">
            <div><span class="step-label">KOREKSI ADMIN</span><h3 id="correction-title">Koreksi catatan absensi</h3></div>
            <button class="button button-quiet" data-close-correction type="button" aria-label="Tutup koreksi">Tutup</button>
          </div>
          <p id="correction-current" class="settings-description"></p>
          <p class="form-hint">Waktu koreksi mengikuti zona waktu perangkat ini; tanggal rekap dihitung dalam zona waktu aplikasi.</p>
          <form id="correction-form" class="correction-form">
            <input name="attendanceId" type="hidden">
            <label class="field-label" for="correction-type">Jenis absensi</label>
            <select id="correction-type" name="attendanceType" required><option value="datang">Datang</option><option value="pulang">Pulang</option></select>
            <label class="field-label" for="correction-schedule">Shift</label>
            <select id="correction-schedule" name="scheduleId" required></select>
            <label class="field-label" for="correction-created-at">Tanggal dan waktu (zona waktu perangkat)</label>
            <input id="correction-created-at" name="createdAt" type="datetime-local" required>
            <label class="field-label" for="correction-note">Keterangan</label>
            <textarea id="correction-note" name="note" rows="2" maxlength="2000"></textarea>
            <label class="field-label" for="correction-reason">Alasan koreksi <span class="required-star">*</span></label>
            <textarea id="correction-reason" name="reason" rows="3" maxlength="1000" required></textarea>
            <div class="correction-form-actions">
              <button class="button button-primary" type="submit">Simpan koreksi</button>
              <button class="button button-secondary" data-close-correction type="button">Batal</button>
            </div>
          </form>
          <div class="correction-history">
            <h4>Riwayat perubahan</h4>
            <div id="correction-history-content"><p class="form-hint">Memuat riwayat…</p></div>
          </div>
        </section>` : ""}
      </section>` : ""}
    </section>
    ${canManageSettings ? `<section id="settings-panel" class="admin-panel${canOpenAnalysis ? " hidden" : ""}">
      <div class="settings-grid">
        <section class="panel-card settings-card rules-card">
            <div class="panel-title"><div><span class="step-label">BATAS DATANG &amp; KETERLAMBATAN</span><h2>Aturan absensi</h2></div><span class="settings-count">Berlaku untuk semua jadwal</span></div>
            <p class="settings-description">Ambang datang awal dan toleransi berlaku pada semua kategori. Perubahan batas datang atau pulang dan keterlambatan menghitung ulang rekap bulan sebelumnya.</p>
          <form id="attendance-rules-form" class="rules-form">
              <label class="field-label" for="late-tolerance">Maksimal toleransi keterlambatan (menit)</label><input id="late-tolerance" name="toleranceMinutes" type="number" min="0" max="180" value="${rules.toleranceMinutes}" required>
              <label class="field-label" for="late-limit">Batas akhir terlambat (menit setelah jam masuk)</label><input id="late-limit" name="lateLimitMinutes" type="number" min="1" max="360" value="${rules.lateLimitMinutes}" required>
              <label class="field-label" for="early-limit">Ambang nilai plus datang awal (menit sebelum jam masuk)</label><input id="early-limit" name="earlyLimitMinutes" type="number" min="0" max="360" value="${rules.earlyLimitMinutes}" required>
              <label class="field-label" for="late-departure-limit">Batas terlambat pulang (menit setelah jadwal pulang)</label><input id="late-departure-limit" name="lateDepartureLimitMinutes" type="number" min="0" max="360" value="${rules.lateDepartureLimitMinutes}" required>
              <p class="form-hint rules-explanation">Absensi Datang tetap diterima meski jauh lebih awal. Kedatangan yang lebih awal daripada ambang ini dihitung sebagai nilai plus. Pulang dihitung terlambat jika melewati jadwal pulang lebih dari batas terlambat pulang.</p>
              <button class="button button-primary" type="submit">Simpan aturan</button>
            </form>
          </section>
          <section class="panel-card settings-card schedules-card">
            <div class="panel-title"><div><span class="step-label">KATEGORI JADWAL</span><h2>Jam masuk dan pulang tiap kategori</h2></div><span class="settings-count">${data.schedules.length} kategori</span></div>
            <p class="settings-description">Ubah nama dan jam kategori, atau tambahkan kategori rolling shift baru. Setiap catatan menyimpan nama dan jam yang berlaku saat absensi dibuat. Kategori yang sudah digunakan pada riwayat tidak dapat dihapus.</p>
            <div class="schedule-editor-list">${data.schedules.map(schedule => `
              <form class="schedule-editor-form" data-schedule-id="${escapeHtml(schedule.id)}">
                <label class="schedule-name-field"><span>Nama kategori</span><input name="label" maxlength="60" value="${escapeHtml(schedule.label)}" required></label>
                <label class="schedule-time-field"><span>Masuk</span><input name="startTime" type="time" value="${escapeHtml(schedule.startTime)}" required></label>
                <label class="schedule-time-field"><span>Pulang</span><input name="endTime" type="time" value="${escapeHtml(schedule.endTime)}" required></label>
                <div class="schedule-editor-actions">
                  <button class="button button-secondary" type="submit">Simpan kategori</button>
                  <button class="button button-quiet" data-delete-schedule="${escapeHtml(schedule.id)}" type="button" aria-label="Hapus kategori ${escapeHtml(schedule.label)}">Hapus</button>
                </div>
              </form>`).join("")}
            </div>
            <form id="add-schedule-form" class="schedule-add-form">
              <label class="schedule-name-field"><span>Nama kategori baru</span><input name="label" maxlength="60" placeholder="Contoh: Shift Malam" required></label>
              <label class="schedule-time-field"><span>Masuk</span><input name="startTime" type="time" value="08:00" required></label>
              <label class="schedule-time-field"><span>Pulang</span><input name="endTime" type="time" value="17:00" required></label>
              <button class="button button-primary" type="submit">Tambah kategori</button>
            </form>
            <p class="form-hint schedule-delete-hint">Kategori yang sudah memiliki riwayat absensi tidak dapat dihapus.</p>
          </section>
          <section class="panel-card settings-card">
            <div class="panel-title"><div><span class="step-label">DAFTAR PILIHAN</span><h2>Nama peserta</h2></div><span class="settings-count">${data.people.length}</span></div>
            <p class="settings-description">Tambahkan nama yang boleh dipilih pada formulir absensi. Karyawan memilih shift yang sedang dijalani setiap hari.</p>
            <form id="add-person-form" class="employee-add-form">
              <input name="name" maxlength="80" placeholder="Contoh: Andi Saputra" required>
              <button class="button button-primary" type="submit">Tambah</button>
            </form>
            <ul class="manage-list employee-list">${data.people.length ? data.people.map(person => `<li class="employee-manage-row">
              <span><strong>${escapeHtml(person.name)}</strong></span>
              <button class="icon-button" data-delete-person="${person.id}" type="button" aria-label="Hapus ${escapeHtml(person.name)}">×</button>
            </li>`).join("") : '<li class="list-empty">Belum ada nama.</li>'}</ul>
          </section>
        <section class="panel-card settings-card">
          <div class="panel-title"><div><span class="step-label">SESUAIKAN FORM</span><h2>Kolom tambahan</h2></div><span class="settings-count">${data.fields.length}</span></div>
          <p class="settings-description">Tambahkan isian khusus seperti divisi, status, atau jam datang.</p>
          <form id="add-field-form" class="field-builder">
            <label class="field-label" for="field-label">Nama kolom</label><input id="field-label" name="label" maxlength="60" placeholder="Contoh: Divisi" required>
            <label class="field-label" for="field-type">Jenis input</label>
            <div class="select-wrap"><select id="field-type" name="type"><option value="text">Teks</option><option value="number">Angka</option><option value="date">Tanggal</option><option value="select">Dropdown pilihan</option><option value="checkbox">Centang</option></select><span class="select-chevron" aria-hidden="true">⌄</span></div>
            <div id="field-options-wrap" class="hidden"><label class="field-label" for="field-options">Pilihan dropdown</label><input id="field-options" name="options" placeholder="Hadir, Izin, Sakit"><span class="form-hint">Pisahkan setiap pilihan dengan koma.</span></div>
            <label class="checkbox-field setting-required" for="field-required"><input id="field-required" name="required" type="checkbox"><span>Wajib diisi oleh peserta</span></label>
            <button class="button button-primary" type="submit">Tambah kolom <span aria-hidden="true">+</span></button>
          </form>
          <ul class="manage-list field-list">${data.fields.length ? data.fields.map(field => `<li><span><strong>${escapeHtml(field.label)}</strong><small>${escapeHtml(fieldTypes[field.type] || field.type)} · ${field.required ? "Wajib diisi" : "Opsional"}${field.type === "select" ? ` · ${field.options.map(escapeHtml).join(", ")}` : ""}</small></span><button class="icon-button" data-delete-field="${field.id}" type="button" aria-label="Hapus kolom ${escapeHtml(field.label)}">×</button></li>`).join("") : '<li class="list-empty">Belum ada kolom tambahan.</li>'}</ul>
        </section>
        ${usersMarkup}
        ${isMaster ? `<section class="panel-card settings-card password-card">
          <div><span class="step-label">KEAMANAN</span><h2>Ubah kata sandi admin</h2><p class="settings-description">Gunakan kata sandi baru minimal 12 karakter.</p></div>
          <form id="change-password-form" class="field-builder">
            <label class="field-label" for="current-password">Kata sandi saat ini</label><input id="current-password" name="currentPassword" type="password" autocomplete="current-password" required>
            <label class="field-label" for="new-password">Kata sandi baru</label><input id="new-password" name="newPassword" type="password" minlength="12" autocomplete="new-password" required>
            <button class="button button-secondary" type="submit">Perbarui kata sandi</button>
          </form>
        </section>` : ""}
      </div>
    </section>` : ""}`;
  if (canManageSettings) {
    $("#field-type").addEventListener("change", event => $("#field-options-wrap").classList.toggle("hidden", event.target.value !== "select"));
  }
  if (canViewReports) {
    $("#summary-month").addEventListener("change", event => loadMonthlyReport(event.target.value));
    loadMonthlyReport(currentMonth);
  }
  setAdminTab(canOpenAnalysis ? "analysis" : "settings");
}

function formatDate(value) {
  return new Date(value).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" });
}
function formatTime(value) {
  return new Date(value).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });
}
function formatShortDate(value) {
  return new Date(`${value}T12:00:00`).toLocaleDateString("id-ID", { day: "numeric", month: "short" });
}

function formatMonth(value) {
  const [year, month] = value.split("-").map(Number);
  return new Date(year, month - 1, 1).toLocaleDateString("id-ID", { month: "long", year: "numeric" });
}

function renderEmployeeCalendar(data) {
  const [year, month] = data.month.split("-").map(Number);
  const firstDayOffset = (new Date(year, month - 1, 1).getDay() + 6) % 7;
  const weekdays = ["Sen", "Sel", "Rab", "Kam", "Jum", "Sab", "Min"];
  const leadingCells = Array.from({ length: firstDayOffset }, () =>
    '<span class="calendar-empty" aria-hidden="true"></span>'
  ).join("");
  const dayCells = data.days.map(day => {
    const disabled = ["future", "pending", "not-employed"].includes(day.status);
    const indicators = [
      day.overtime ? '<span class="calendar-day-indicator calendar-day-indicator--overtime">Potensi lembur</span>' : "",
      day.incomplete ? '<span class="calendar-day-indicator calendar-day-indicator--incomplete">Belum lengkap</span>' : ""
    ].join("");
    const ariaLabel = `${day.date}: ${day.label}${day.overtime ? ", potensi lembur" : ""}${day.incomplete ? ", absensi belum lengkap" : ""}`;
    return `<button class="calendar-day calendar-day--${escapeHtml(day.color)}${disabled ? " calendar-day--disabled" : ""}" type="button" role="gridcell" data-calendar-date="${day.date}" aria-label="${escapeHtml(ariaLabel)}"${disabled ? " disabled" : ""}>
      <span class="calendar-day-number">${day.day}</span>
      <span class="calendar-day-status">${escapeHtml(day.label)}</span>
      ${indicators}
    </button>`;
  }).join("");
  const summary = data.summary;
  $("#calendar-summary").innerHTML = `
    <span class="calendar-summary-title">${escapeHtml(data.employee)} · ${escapeHtml(formatMonth(data.month))}</span>
    <span class="calendar-summary-item calendar-summary--present">Hadir <strong>${summary.present}</strong></span>
    <span class="calendar-summary-item calendar-summary--late">Terlambat <strong>${summary.late}</strong></span>
    <span class="calendar-summary-item calendar-summary--early">Nilai plus <strong>${summary.early}</strong></span>
    <span class="calendar-summary-item calendar-summary--absent">Tidak masuk/libur <strong>${summary.absent}</strong></span>
    <span class="calendar-summary-item calendar-summary--overtime">Potensi lembur <strong>${summary.overtime}</strong></span>
    <span class="calendar-summary-item calendar-summary--incomplete">Belum lengkap <strong>${summary.incomplete}</strong></span>`;
  $("#attendance-calendar").innerHTML = `
    <div class="calendar-month-heading">${escapeHtml(formatMonth(data.month))}</div>
    <div class="calendar-grid" role="grid" aria-label="Kalender absensi ${escapeHtml(data.employee)} bulan ${escapeHtml(formatMonth(data.month))}">
      ${weekdays.map(day => `<span class="calendar-weekday" role="columnheader">${day}</span>`).join("")}
      ${leadingCells}${dayCells}
    </div>`;
  $("#calendar-day-detail").classList.add("hidden");
}

function renderCalendarDayDetail(day) {
  const detail = $("#calendar-day-detail");
  const dateLabel = new Date(`${day.date}T12:00:00`).toLocaleDateString("id-ID", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric"
  });
  const records = day.records.length
    ? `<div class="calendar-record-list">${day.records.map(record => `
        <article class="calendar-record">
          <strong>${record.type === "datang" ? "Datang" : "Pulang"} · ${escapeHtml(formatTime(record.createdAt))}</strong>
          <span>${escapeHtml(record.scheduleLabel)} (${escapeHtml(record.scheduleStartTime)}–${escapeHtml(record.scheduleEndTime)})</span>
          ${record.note ? `<p>${escapeHtml(record.note)}</p>` : ""}
          ${record.hasPhoto ? `<a class="photo-link" href="/api/admin/attendance/${encodeURIComponent(record.id)}/photo" target="_blank" rel="noopener">Lihat foto ↗</a>` : ""}
        </article>`).join("")}</div>`
    : '<p class="form-hint">Tidak ada catatan absensi pada tanggal ini.</p>';
  const overtimeNote = day.overtime
    ? `<p class="calendar-detail-note">Jam Pulang melewati jadwal lebih dari ${employeeCalendar.overtimeThresholdMinutes} menit. Ini indikator potensi lembur, bukan persetujuan lembur.</p>`
    : "";
  const incompleteNote = day.incomplete
    ? '<p class="calendar-detail-note">Catatan Datang atau Pulang belum lengkap.</p>'
    : "";
  detail.innerHTML = `
    <div class="calendar-detail-heading">
      <div><span class="step-label">DETAIL TANGGAL</span><h3>${escapeHtml(dateLabel)}</h3></div>
      <button class="button button-quiet" data-close-calendar-detail type="button">Tutup</button>
    </div>
    <span class="calendar-detail-status calendar-day--${escapeHtml(day.color)}">${escapeHtml(day.label)}</span>
    ${overtimeNote}${incompleteNote}${records}`;
  detail.classList.remove("hidden");
  detail.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function loadEmployeeCalendar() {
  const form = $("#attendance-calendar-form");
  const employeeName = form.elements.employeeName.value;
  const month = form.elements.month.value;
  const content = $("#attendance-calendar");
  const button = $('button[type="submit"]', form);
  const requestSequence = ++calendarRequestSequence;
  employeeCalendar = null;
  $("#calendar-summary").textContent = "";
  $("#calendar-day-detail").classList.add("hidden");
  content.innerHTML = loadingMessage("Memuat kalender absensi…");
  button.disabled = true;
  try {
    const params = new URLSearchParams({ employeeName, month });
    const result = await api(`/api/admin/calendar?${params}`);
    if (requestSequence !== calendarRequestSequence) return;
    employeeCalendar = result;
    renderEmployeeCalendar(result);
  } catch (error) {
    if (requestSequence !== calendarRequestSequence) return;
    content.innerHTML = `<p class="empty-cell calendar-placeholder">${escapeHtml(error.message)}</p>`;
    showToast(error.message, true);
  } finally {
    if (requestSequence === calendarRequestSequence) button.disabled = false;
  }
}

async function loadMonthlyReport(month) {
  const sequence = ++monthlyReportSequence;
  const content = $("#monthly-report-content");
  if (!content) return;
  content.innerHTML = loadingMessage("Memuat rekap bulanan…");
  try {
    const report = await api(`/api/admin/summary?month=${encodeURIComponent(month)}`);
    if (sequence !== monthlyReportSequence || !$("#monthly-report-content")) return;
    const pendingNote = report.daysPending
      ? report.currentDayIncluded
        ? ` · ${report.daysPending} hari tersisa di bulan ini belum direkap`
        : ` · hari ini menunggu jam pulang sesuai jadwal masing-masing, ${report.daysPending} hari belum direkap`
      : "";
    const note = `Rekap ${formatMonth(report.month)} · ${report.daysIncluded} hari kalender selesai dihitung${pendingNote}. Masuk menghitung hari dengan absensi Datang yang tidak melewati batas keterlambatan; tidak masuk mencakup hari tanpa absensi Datang atau Datang melewati batas tersebut.`;
    $("#monthly-report-note").textContent = note;
    content.innerHTML = `
      <table class="monthly-table">
        <thead><tr><th>Nama karyawan</th><th>Shift digunakan</th><th>Masuk</th><th>Terlambat</th><th>Masuk awal</th><th>Nilai plus (&gt;${report.rules.earlyLimitMinutes} menit awal)</th><th>Pulang terlambat (&gt;${report.rules.lateDepartureLimitMinutes} menit)</th><th>Tidak masuk / libur</th></tr></thead>
        <tbody>${report.employees.length ? report.employees.map(employee => `<tr>
          <td><strong>${escapeHtml(employee.name)}</strong></td><td>${employee.scheduleLabels.map(escapeHtml).join(", ") || "—"}</td>
          <td>${employee.present}</td><td>${employee.late}</td><td>${employee.early}</td><td>${employee.earlyBonus}</td><td>${employee.lateDeparture}</td><td>${employee.absent}</td>
        </tr>`).join("") : '<tr><td colspan="8" class="empty-cell">Belum ada nama karyawan.</td></tr>'}</tbody>
      </table>`;
  } catch (error) {
    if (sequence !== monthlyReportSequence || !$("#monthly-report-content")) return;
    content.innerHTML = `<p class="empty-cell">${escapeHtml(error.message)}</p>`;
  }
}

async function loadAttendanceRecords() {
  if (recordsLoading || !recordsHasMore && recordsLoaded) return;
  const button = $("#load-records-button");
  const feedback = $("#records-feedback");
  const tableBody = $("#records-table-body");
  const requestSequence = recordsRequestSequence;
  recordsLoading = true;
  const stopButtonLoading = beginButtonLoading(button, "Memuat riwayat");
  feedback.textContent = "Memuat 25 catatan riwayat…";
  try {
    const params = new URLSearchParams({ offset: String(recordsOffset) });
    const name = $("#records-person-filter").value;
    const date = $("#records-date-filter").value;
    if (name) params.set("name", name);
    if (date) params.set("date", date);
    const result = await api(`/api/admin/records?${params}`);
    if (requestSequence !== recordsRequestSequence) return;
    if (result.records.length) {
      const emptyRow = tableBody.querySelector(".empty-cell");
      if (emptyRow) tableBody.replaceChildren();
      tableBody.insertAdjacentHTML("beforeend", result.records.map(renderRecord).join(""));
    } else if (!recordsLoaded) {
      tableBody.innerHTML = '<tr><td colspan="4" class="empty-cell">Belum ada data absensi.</td></tr>';
    }
    recordsOffset += result.records.length;
    recordsLoaded = true;
    recordsHasMore = result.hasMore;
    $("#records-count").textContent = `${recordsOffset} dimuat`;
    feedback.textContent = recordsHasMore
      ? "Tampilkan 25 catatan berikutnya jika diperlukan."
      : "Semua catatan riwayat telah dimuat.";
  } catch (error) {
    if (requestSequence !== recordsRequestSequence) return;
    feedback.textContent = `Riwayat gagal dimuat: ${error.message}`;
    showToast(error.message, true);
  } finally {
    stopButtonLoading();
    if (requestSequence !== recordsRequestSequence) return;
    recordsLoading = false;
    button.textContent = recordsHasMore ? "Muat 25 berikutnya" : recordsLoaded ? "Riwayat selesai" : "Coba lagi";
    button.disabled = recordsLoaded && !recordsHasMore;
  }
}

function resetAttendanceRecords(message) {
  recordsRequestSequence += 1;
  recordsOffset = 0;
  recordsLoaded = false;
  recordsHasMore = false;
  recordsLoading = false;
  $("#correction-panel").classList.add("hidden");
  $("#records-count").textContent = "Belum dimuat";
  $("#records-feedback").textContent = message;
  $("#records-table-body").innerHTML = '<tr><td colspan="4" class="empty-cell">Klik “Muat riwayat” untuk menampilkan catatan.</td></tr>';
  const button = $("#load-records-button");
  button.disabled = false;
  button.textContent = "Muat riwayat";
}

function toLocalDateTimeInput(value) {
  const date = new Date(value);
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 16);
}

async function refreshDashboard() {
  adminData = await api("/api/admin/data");
  renderDashboard(adminData);
}

function setAdminTab(tab) {
  if (!adminData) return;
  const permissions = adminData.currentUser.permissions;
  const canViewReports = permissions.includes("view_reports");
  const canCorrectAttendance = permissions.includes("correct_attendance");
  const canManageSettings = adminData.currentUser.role === "master" || permissions.includes("manage_settings");
  const canOpenAnalysis = canViewReports || canCorrectAttendance;
  const selectedTab = tab === "calendar" && canOpenAnalysis
    ? "calendar"
    : tab === "analysis" && canOpenAnalysis
    ? "analysis"
    : tab === "settings" && canManageSettings
      ? "settings"
      : canOpenAnalysis ? "analysis" : "settings";
  document.querySelectorAll("#admin-dashboard .admin-tab").forEach(button => button.classList.toggle("active", button.dataset.adminTab === selectedTab));
  $("#analysis-panel")?.classList.toggle("hidden", selectedTab !== "analysis");
  $("#calendar-panel")?.classList.toggle("hidden", selectedTab !== "calendar");
  $("#settings-panel")?.classList.toggle("hidden", selectedTab !== "settings");
}

attendanceNav.addEventListener("click", () => setView("attendance"));
adminNav.addEventListener("click", () => setView("admin"));
$("#person-select").addEventListener("change", () => updateAttendanceScheduleHint());
document.addEventListener("change", event => {
  if (!event.target.matches("#records-person-filter, #records-date-filter")) return;
  resetAttendanceRecords("Filter diperbarui. Klik “Muat riwayat” untuk menampilkan catatan.");
});
$("#today-date").textContent = new Date().toLocaleDateString("id-ID", { weekday: "long", day: "numeric", month: "long" });

$("#attendance-form").addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = $(".submit-button", form);
  const feedback = $("#attendance-feedback");
  if (!capturedPhoto) {
    feedback.textContent = "Ambil foto menggunakan kamera sebelum mengirim absensi.";
    feedback.className = "feedback feedback-error";
    $("#camera-start").focus();
    return;
  }
  const values = {};
  for (const field of currentForm.fields) {
    const input = $(`[data-field-id="${field.id}"]`, form);
    if (field.type === "checkbox") values[field.id] = input.checked ? "true" : "false";
    else if (input.value) values[field.id] = input.value;
  }
  const body = new FormData();
  body.append("name", $("#person-select").value);
  body.append("scheduleId", lockedScheduleId || $("#schedule-select").value);
  body.append("attendanceType", $("#attendance-type").value);
  body.append("note", $("#attendance-note").value);
  body.append("values", JSON.stringify(values));
  body.append("photo", capturedPhoto);
  const stopButtonLoading = beginButtonLoading(submit, "Mengirim absensi");
  form.setAttribute("aria-busy", "true");
  feedback.className = "feedback hidden";
  try {
    const result = await api("/api/attendance", { method: "POST", body });
    form.reset();
    clearCapturedPhoto();
    await updateAttendanceScheduleHint();
    feedback.textContent = result.message;
    feedback.className = "feedback feedback-success";
  } catch (error) {
    if (error.status === 409) await updateAttendanceScheduleHint();
    feedback.textContent = error.message;
    feedback.className = "feedback feedback-error";
  } finally {
    form.removeAttribute("aria-busy");
    stopButtonLoading();
  }
});

function stopCamera() {
  cameraStream?.getTracks().forEach(track => track.stop());
  cameraStream = null;
  $("#camera-video").srcObject = null;
  $("#camera-video").classList.add("hidden");
  $("#camera-capture").classList.add("hidden");
  $("#camera-capture").disabled = true;
  $("#camera-switch").classList.add("hidden");
}

function clearCapturedPhoto() {
  stopCamera();
  capturedPhoto = null;
  $("#camera-start").classList.remove("hidden");
  $("#camera-retake").classList.add("hidden");
  $("#photo-preview").classList.add("hidden");
  $("#photo-preview").removeAttribute("src");
  if (photoPreviewUrl) URL.revokeObjectURL(photoPreviewUrl);
  photoPreviewUrl = null;
  $("#camera-hint").textContent = "Ambil foto langsung dengan kamera perangkat. Izin kamera diperlukan.";
}

$("#camera-start").addEventListener("click", async () => {
  const hint = $("#camera-hint");
  if (!navigator.mediaDevices?.getUserMedia) {
    hint.textContent = "Browser tidak mendukung akses kamera. Buka situs melalui HTTPS di browser terbaru.";
    return;
  }
  const stopButtonLoading = beginButtonLoading($("#camera-start"), "Membuka kamera");
  hint.textContent = "Meminta izin kamera…";
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: cameraFacingMode } }
    });
    cameraStream = stream;
    const video = $("#camera-video");
    video.srcObject = cameraStream;
    await video.play();
    video.classList.remove("hidden");
    video.classList.toggle("camera-mirrored", cameraFacingMode === "user");
    $("#camera-start").classList.add("hidden");
    $("#camera-capture").classList.remove("hidden");
    $("#camera-capture").disabled = false;
    $("#camera-switch").textContent = cameraFacingMode === "environment"
      ? "Gunakan kamera depan"
      : "Gunakan kamera belakang";
    $("#camera-switch").classList.remove("hidden");
    hint.textContent = `Kamera ${cameraFacingMode === "environment" ? "belakang" : "depan"} aktif. Arahkan kamera, lalu ambil foto.`;
  } catch (error) {
    const message = error.name === "NotAllowedError"
      ? "Izin kamera ditolak. Izinkan akses kamera pada pengaturan browser lalu coba lagi."
      : error.name === "NotFoundError"
        ? "Kamera tidak ditemukan pada perangkat ini."
        : error.name === "NotReadableError"
          ? "Kamera sedang digunakan aplikasi lain. Tutup aplikasi tersebut lalu coba lagi."
          : "Kamera tidak dapat dibuka. Pastikan situs menggunakan HTTPS dan izin kamera diaktifkan.";
    stopCamera();
    $("#camera-start").classList.remove("hidden");
    hint.textContent = message;
  } finally {
    stopButtonLoading();
  }
});

$("#camera-switch").addEventListener("click", async () => {
  const hint = $("#camera-hint");
  const previousFacingMode = cameraFacingMode;
  const nextFacingMode = previousFacingMode === "environment" ? "user" : "environment";
  const stopButtonLoading = beginButtonLoading($("#camera-switch"), "Mengganti kamera");
  $("#camera-capture").disabled = true;
  hint.textContent = "Mengganti kamera…";
  stopCamera();
  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: nextFacingMode } }
    });
    cameraFacingMode = nextFacingMode;
    const video = $("#camera-video");
    video.srcObject = cameraStream;
    await video.play();
    video.classList.remove("hidden");
    video.classList.toggle("camera-mirrored", cameraFacingMode === "user");
    $("#camera-start").classList.add("hidden");
    $("#camera-capture").classList.remove("hidden");
    $("#camera-capture").disabled = false;
    $("#camera-switch").textContent = cameraFacingMode === "environment"
      ? "Gunakan kamera depan"
      : "Gunakan kamera belakang";
    $("#camera-switch").classList.remove("hidden");
    hint.textContent = `Kamera ${cameraFacingMode === "environment" ? "belakang" : "depan"} aktif. Arahkan kamera, lalu ambil foto.`;
  } catch (error) {
    const message = error.name === "NotAllowedError"
      ? "Izin untuk mengganti kamera ditolak. Periksa izin kamera browser."
      : error.name === "NotFoundError"
        ? `Kamera ${nextFacingMode === "user" ? "depan" : "belakang"} tidak ditemukan pada perangkat ini.`
        : "Kamera tidak dapat diganti. Coba buka kamera kembali.";
    stopCamera();
    $("#camera-start").classList.remove("hidden");
    hint.textContent = message;
  } finally {
    stopButtonLoading();
  }
});

$("#camera-capture").addEventListener("click", async () => {
  const video = $("#camera-video");
  if (!cameraStream || !video.videoWidth || !video.videoHeight) {
    $("#camera-hint").textContent = "Kamera belum siap. Tunggu sebentar lalu coba lagi.";
    return;
  }
  const maxFileSize = 3.5 * 1024 * 1024;
  const stopButtonLoading = beginButtonLoading($("#camera-capture"), "Memproses foto");
  let scale = Math.min(1, 1920 / Math.max(video.videoWidth, video.videoHeight));
  let blob;
  try {
    for (let attempt = 0; attempt < 7; attempt += 1) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      const context = canvas.getContext("2d");
      if (cameraFacingMode === "user") {
        context.translate(canvas.width, 0);
        context.scale(-1, 1);
      }
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.88 - Math.min(attempt, 4) * 0.1));
      if (!blob) throw new Error("Foto tidak dapat diproses. Coba ambil ulang.");
      if (blob.size <= maxFileSize) break;
      scale *= 0.8;
    }
    if (!blob || blob.size > maxFileSize) throw new Error("Ukuran foto masih terlalu besar. Coba ambil ulang.");
    capturedPhoto = new File([blob], `absensi-${Date.now()}.jpg`, { type: "image/jpeg" });
    if (photoPreviewUrl) URL.revokeObjectURL(photoPreviewUrl);
    photoPreviewUrl = URL.createObjectURL(capturedPhoto);
    $("#photo-preview").src = photoPreviewUrl;
    $("#photo-preview").classList.remove("hidden");
    stopCamera();
    $("#camera-start").classList.add("hidden");
    $("#camera-retake").classList.remove("hidden");
    $("#camera-hint").textContent = "Foto siap dikirim. Ambil ulang jika hasilnya belum sesuai.";
  } catch (error) {
    $("#camera-hint").textContent = error.message;
  } finally {
    stopButtonLoading();
    if (!cameraStream) $("#camera-capture").disabled = true;
  }
});

$("#camera-retake").addEventListener("click", () => {
  clearCapturedPhoto();
  $("#camera-start").click();
});

document.addEventListener("click", async event => {
  const passwordToggle = event.target.closest("[data-password-toggle]");
  if (passwordToggle) {
    const input = document.getElementById(passwordToggle.dataset.passwordToggle);
    if (!input) return;
    const showPassword = input.type === "password";
    input.type = showPassword ? "text" : "password";
    passwordToggle.textContent = showPassword ? "Sembunyikan" : "Lihat";
    passwordToggle.setAttribute("aria-pressed", String(showPassword));
    return;
  }
  const adminLink = event.target.closest("[data-open-admin]");
  if (adminLink) return setView("admin");
  if (event.target.closest("[data-retry-admin]")) return openAdmin();
  const tab = event.target.closest("[data-admin-tab]");
  if (tab && adminData) return setAdminTab(tab.dataset.adminTab);
  if (event.target.closest("#logout-button")) {
    const stopButtonLoading = beginButtonLoading($("#logout-button"), "Keluar…");
    try {
      await api("/api/admin/logout", { method: "POST", body: "{}" });
      showToast("Anda telah keluar dari panel admin.");
      await openAdmin();
    } catch (error) {
      showToast(error.message, true);
    } finally {
      stopButtonLoading();
    }
    return;
  }
  if (event.target.closest("#load-records-button")) {
    await loadAttendanceRecords();
    return;
  }
  const calendarDay = event.target.closest("[data-calendar-date]");
  if (calendarDay && employeeCalendar) {
    const day = employeeCalendar.days.find(candidate => candidate.date === calendarDay.dataset.calendarDate);
    if (day) renderCalendarDayDetail(day);
    return;
  }
  if (event.target.closest("[data-close-calendar-detail]")) {
    $("#calendar-day-detail").classList.add("hidden");
    return;
  }
  if (event.target.closest("[data-close-correction]")) {
    $("#correction-panel").classList.add("hidden");
    return;
  }
  const correctionButton = event.target.closest("[data-correct-record]");
  if (correctionButton) {
    const form = $("#correction-form");
    const panel = $("#correction-panel");
    const recordId = correctionButton.dataset.correctRecord;
    form.elements.attendanceId.value = recordId;
    form.elements.attendanceType.value = correctionButton.dataset.type;
    $("#correction-schedule").innerHTML = adminData.schedules.map(schedule =>
      `<option value="${escapeHtml(schedule.id)}">${escapeHtml(schedule.label)} (${escapeHtml(schedule.startTime)}–${escapeHtml(schedule.endTime)})</option>`
    ).join("");
    $("#correction-schedule").value = correctionButton.dataset.scheduleId;
    form.elements.createdAt.value = toLocalDateTimeInput(correctionButton.dataset.createdAt);
    form.elements.note.value = correctionButton.dataset.note;
    form.elements.reason.value = "";
    $("#correction-current").textContent = `Catatan saat ini untuk ${correctionButton.dataset.name}: ${correctionButton.dataset.type === "datang" ? "Datang" : "Pulang"} · ${formatDate(correctionButton.dataset.createdAt)} ${formatTime(correctionButton.dataset.createdAt)} · Shift ${correctionButton.dataset.scheduleLabel} (${correctionButton.dataset.scheduleStart}–${correctionButton.dataset.scheduleEnd}). Isi perubahan dan alasan koreksi.`;
    $("#correction-history-content").innerHTML = loadingMessage("Memuat riwayat koreksi…");
    panel.classList.remove("hidden");
    panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
    const historySequence = ++correctionHistorySequence;
    try {
      const result = await api(`/api/admin/records/${recordId}/corrections`);
      if (historySequence !== correctionHistorySequence ||
          form.elements.attendanceId.value !== recordId) return;
      $("#correction-history-content").innerHTML = renderCorrectionHistory(result.corrections);
    } catch (error) {
      if (historySequence !== correctionHistorySequence) return;
      $("#correction-history-content").textContent = `Riwayat koreksi gagal dimuat: ${error.message}`;
      showToast(error.message, true);
    }
    return;
  }
  const removePerson = event.target.closest("[data-delete-person]");
  const removeField = event.target.closest("[data-delete-field]");
  const removeSchedule = event.target.closest("[data-delete-schedule]");
  const removeAdminUser = event.target.closest("[data-delete-admin-user]");
  if (removePerson || removeField || removeSchedule || removeAdminUser) {
    const button = removePerson || removeField || removeSchedule || removeAdminUser;
    const isPerson = Boolean(removePerson);
    const isSchedule = Boolean(removeSchedule);
    const resource = removeAdminUser ? "users" : isPerson ? "people" : isSchedule ? "schedules" : "fields";
    const id = removeAdminUser
      ? removeAdminUser.dataset.deleteAdminUser
      : button.dataset[isPerson ? "deletePerson" : isSchedule ? "deleteSchedule" : "deleteField"];
    const targetName = removeAdminUser ? "user ini" : isPerson ? "nama ini" : isSchedule ? "kategori jadwal ini" : "kolom ini";
    if (!window.confirm(`Hapus ${targetName} dari pengaturan?${isSchedule ? " Kategori yang sudah dipakai tidak dapat dihapus." : ""}${removeAdminUser ? " Sesi user akan berakhir." : ""}`)) return;
    const stopButtonLoading = beginButtonLoading(button, "Menghapus…");
    try {
      const result = await api(`/api/admin/${resource}/${id}`, { method: "DELETE" });
      await refreshDashboard();
      if (!removeAdminUser) await loadForm();
      showToast(result.message || (isPerson ? "Nama berhasil dihapus." : "Kolom berhasil dihapus."));
    } catch (error) {
      showToast(error.message, true);
    } finally {
      stopButtonLoading();
    }
    return;
  }
});

document.addEventListener("submit", async event => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement) || form.id === "attendance-form") return;
  const submitButton = $('button[type="submit"]', form);
  const loadingLabel = form.id === "attendance-calendar-form"
    ? "Memuat kalender"
    : form.id === "admin-login-form" || form.id === "admin-setup-form"
      ? "Memeriksa akun"
      : "Menyimpan…";
  const stopButtonLoading = beginButtonLoading(submitButton, loadingLabel);
  form.setAttribute("aria-busy", "true");
  try {
    if (form.id === "attendance-calendar-form") {
      event.preventDefault();
      await loadEmployeeCalendar();
    } else if (form.id === "add-admin-user-form") {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      data.permissions = [...form.querySelectorAll('input[name="permissions"]:checked')].map(input => input.value);
      try {
        const result = await api("/api/admin/users", { method: "POST", body: JSON.stringify(data) });
        await refreshDashboard();
        showToast(result.message);
      } catch (error) {
        showToast(error.message, true);
      }
    } else if (form.matches(".user-permissions-form")) {
      event.preventDefault();
      const permissions = [...form.querySelectorAll('input[name="permissions"]:checked')].map(input => input.value);
      try {
        const result = await api(`/api/admin/users/${encodeURIComponent(form.dataset.userId)}`, {
          method: "PUT",
          body: JSON.stringify({ permissions })
        });
        await refreshDashboard();
        showToast(result.message);
      } catch (error) {
        showToast(error.message, true);
      }
    } else if (form.matches(".user-reset-password-form")) {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      try {
        const result = await api(`/api/admin/users/${encodeURIComponent(form.dataset.userId)}/password`, {
          method: "POST",
          body: JSON.stringify(data)
        });
        form.reset();
        showToast(result.message);
      } catch (error) {
        showToast(error.message, true);
      }
    } else if (form.id === "correction-form") {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      const correctedAt = new Date(data.createdAt);
      if (!Number.isFinite(correctedAt.getTime())) {
        showToast("Tanggal dan waktu koreksi tidak valid.", true);
        return;
      }
      const submitButton = $('button[type="submit"]', form);
      submitButton.disabled = true;
      try {
        const result = await api(`/api/admin/records/${encodeURIComponent(data.attendanceId)}`, {
          method: "PUT",
          body: JSON.stringify({
            attendanceType: data.attendanceType,
            scheduleId: data.scheduleId,
            createdAt: correctedAt.toISOString(),
            note: data.note,
            reason: data.reason
          })
        });
        $("#correction-panel").classList.add("hidden");
        showToast(result.message);
        resetAttendanceRecords("Riwayat diperbarui setelah koreksi.");
        await Promise.all([loadAttendanceRecords(), loadMonthlyReport($("#summary-month").value)]);
      } catch (error) {
        showToast(error.message, true);
      } finally {
        submitButton.disabled = false;
      }
    } else if (form.id === "admin-login-form" || form.id === "admin-setup-form") {
      event.preventDefault();
      const isSetup = form.id === "admin-setup-form";
      const data = Object.fromEntries(new FormData(form));
      const errorBox = $("#auth-error");
      try {
        await api(`/api/admin/${isSetup ? "setup" : "login"}`, {
          method: "POST",
          body: JSON.stringify({ username: data.username, password: data.password })
        });
        await openAdmin();
      } catch (error) {
        errorBox.textContent = error.message;
      }
    } else if (form.id === "add-person-form") {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      try {
        await api("/api/admin/people", { method: "POST", body: JSON.stringify(data) });
        await refreshDashboard();
        await loadForm();
        showToast("Nama berhasil ditambahkan.");
      } catch (error) {
        showToast(error.message, true);
      }
    } else if (form.matches(".schedule-editor-form")) {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      try {
        const result = await api(`/api/admin/schedules/${form.dataset.scheduleId}`, {
          method: "PUT",
          body: JSON.stringify(data)
        });
        await refreshDashboard();
        await loadForm();
        showToast(result.message);
      } catch (error) {
        showToast(error.message, true);
      }
    } else if (form.id === "add-schedule-form") {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      try {
        const result = await api("/api/admin/schedules", {
          method: "POST",
          body: JSON.stringify(data)
        });
        await refreshDashboard();
        await loadForm();
        showToast(result.message);
      } catch (error) {
        showToast(error.message, true);
      }
    } else if (form.id === "add-field-form") {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      try {
        await api("/api/admin/fields", {
          method: "POST",
          body: JSON.stringify({ ...data, required: $("#field-required", form).checked })
        });
        await refreshDashboard();
        await loadForm();
        showToast("Kolom berhasil ditambahkan.");
      } catch (error) {
        showToast(error.message, true);
      }
    } else if (form.id === "change-password-form") {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      try {
        const result = await api("/api/admin/password", { method: "POST", body: JSON.stringify(data) });
        form.reset();
        showToast(result.message);
        await openAdmin();
      } catch (error) {
        showToast(error.message, true);
      }
    } else if (form.id === "attendance-rules-form") {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      try {
        const result = await api("/api/admin/rules", {
          method: "POST",
          body: JSON.stringify({
            toleranceMinutes: Number(data.toleranceMinutes),
            lateLimitMinutes: Number(data.lateLimitMinutes),
            earlyLimitMinutes: Number(data.earlyLimitMinutes),
            lateDepartureLimitMinutes: Number(data.lateDepartureLimitMinutes)
          })
        });
        showToast(result.message);
        await refreshDashboard();
        await loadForm();
      } catch (error) {
        showToast(error.message, true);
      }
    }
  } finally {
    form.removeAttribute("aria-busy");
    stopButtonLoading();
  }
});

if (window.location.hash === "#admin") setView("admin");
else loadForm().catch(error => showToast(error.message, true));
