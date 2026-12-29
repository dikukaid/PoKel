/**
 * app.js — Pengendali UI v2: Login/Daftar, OCR KTP, Cek Otomatis Urutan Silsilah,
 * Kanvas Interaktif Bawah-ke-Atas & Sinkronisasi Offline ke Google Spreadsheet
 */
(function () {
  'use strict';

  const db = new window.FamilyDB();
  const G = window.FamilyGraph;
  const E = window.FamilyExport;
  const OCR = window.KtpOCR;

  const state = {
    snap: { persons: [], parentChild: [], unions: [], auditLog: [], syncQueue: [], meta: {} },
    currentUser: null,
    authMode: 'login',
    lastOcrResult: null,
    selectedId: null,
    collapsedIds: new Set(),
    searchQuery: '',
    lang: 'id',
    zoom: 1,
    panX: 0,
    panY: 0,
    dragging: false,
    dragStartX: 0,
    dragStartY: 0,
    panStartX: 0,
    panStartY: 0,
    lastLayout: null
  };

  const I18N = {
    id: {
      tabTree: 'Pohon',
      tabList: 'Anggota',
      tabLineage: 'Cek Silsilah & KTP',
      tabRelation: 'Cek Hubungan',
      tabHistory: 'Riwayat & Sinkron',
      tabSettings: 'Pengaturan',
      searchPlaceholder: 'Cari nama, panggilan, marga...',
      btnAddMember: '+ Tambah Anggota',
      listTitle: 'Daftar Anggota Keluarga',
      relTitle: 'Cek Hubungan Kekerabatan',
      addParent: '+ Orang Tua'
    },
    en: {
      tabTree: 'Tree',
      tabList: 'Members',
      tabLineage: 'Lineage & KTP',
      tabRelation: 'Relationship',
      tabHistory: 'History & Sync',
      tabSettings: 'Settings',
      searchPlaceholder: 'Search name, nickname, clan...',
      btnAddMember: '+ Add Member',
      listTitle: 'Family Members',
      relTitle: 'Relationship Checker',
      addParent: '+ Parent'
    }
  };

  function t(key) {
    return (I18N[state.lang] && I18N[state.lang][key]) || I18N.id[key] || key;
  }

  function canEdit() {
    return !state.currentUser || state.currentUser.role !== 'Pembaca';
  }

  function showToast(msg, duration = 3200) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => el.classList.remove('show'), duration);
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getInitials(p) {
    if (!p || p.isUnknown || !p.fullName) return '?';
    const parts = p.fullName.trim().split(/\s+/);
    return parts.slice(0, 2).map((s) => s[0]).join('').toUpperCase();
  }

  async function sha256(str) {
    if (window.crypto && window.crypto.subtle) {
      const buf = new TextEncoder().encode(str);
      const hash = await window.crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, '0')).join('');
    }
    // Fallback sederhana untuk lingkungan non-HTTPS lokal
    let h = 0;
    for (let i = 0; i < str.length; i++) h = ((h << 5) - h + str.charCodeAt(i)) | 0;
    return 'local_' + Math.abs(h).toString(16);
  }

  /* ================== AUTH / LOGIN ================== */
  function updateUserUI() {
    const pill = document.getElementById('user-pill');
    const nameEl = document.getElementById('user-pill-name');
    const roleEl = document.getElementById('user-pill-role');
    const addBtn = document.getElementById('btn-add-root-or-person');

    if (state.currentUser) {
      pill.style.display = 'inline-flex';
      nameEl.textContent = state.currentUser.name || state.currentUser.email;
      roleEl.textContent = state.currentUser.role || 'Editor';
      addBtn.style.display = canEdit() ? 'inline-flex' : 'none';
    } else {
      pill.style.display = 'none';
      addBtn.style.display = 'inline-flex';
    }
  }

  function openAuthOverlay() {
    document.getElementById('auth-alert').innerHTML = '';
    document.getElementById('auth-overlay').classList.add('open');
  }

  function closeAuthOverlay() {
    document.getElementById('auth-overlay').classList.remove('open');
  }

  function setAuthMode(mode) {
    state.authMode = mode;
    document.querySelectorAll('[data-auth-tab]').forEach((b) => b.classList.toggle('active', b.dataset.authTab === mode));
    document.getElementById('auth-name-field').style.display = mode === 'register' ? 'block' : 'none';
    document.getElementById('auth-submit-btn').textContent = mode === 'register' ? 'Daftar & Masuk' : 'Masuk';
    document.getElementById('auth-alert').innerHTML = '';
  }

  async function handleAuthSubmit(e) {
    e.preventDefault();
    const alertBox = document.getElementById('auth-alert');
    const email = document.getElementById('auth-email').value.trim().toLowerCase();
    const password = document.getElementById('auth-password').value;
    const name = document.getElementById('auth-name').value.trim();

    if (!email || !password || password.length < 4) {
      alertBox.innerHTML = '<div class="alert alert-error">Email dan kata sandi (min. 4 karakter) wajib diisi.</div>';
      return;
    }
    if (state.authMode === 'register' && !name) {
      alertBox.innerHTML = '<div class="alert alert-error">Nama lengkap wajib diisi saat mendaftar.</div>';
      return;
    }

    const passHash = await sha256(email + ':' + password);
    const gasUrl = await db.getGasUrl();
    const localUsers = (await db.getMeta('localUsers', [])) || [];

    // 1. Jika GAS terhubung & online -> verifikasi ke Google Spreadsheet
    if (gasUrl && db.isOnline()) {
      try {
        alertBox.innerHTML = '<div class="alert alert-info">Menghubungkan ke server Google Apps Script...</div>';
        const res = await db.callGas(gasUrl, {
          action: state.authMode,
          email,
          name,
          passHash
        });
        if (!res || !res.ok) {
          alertBox.innerHTML = `<div class="alert alert-error">${escapeHtml((res && res.error) || 'Autentikasi gagal.')}</div>`;
          return;
        }
        const user = res.user;
        // Simpan cache kredensial lokal untuk login offline berikutnya
        const idx = localUsers.findIndex((u) => u.email === email);
        const cached = { id: user.id, email: user.email, name: user.name, role: user.role, passHash };
        if (idx >= 0) localUsers[idx] = cached;
        else localUsers.push(cached);
        await db.setMeta('localUsers', localUsers);

        state.currentUser = user;
        await db.setMeta('currentUser', user);
        await db.setMeta('sessionActive', true);
        updateUserUI();
        closeAuthOverlay();
        showToast(`Selamat datang, ${user.name} (${user.role})`);
        await postLoginFlow();
        return;
      } catch (err) {
        alertBox.innerHTML = `<div class="alert alert-warn">Tidak dapat menghubungi server (${escapeHtml(err.message)}). Mencoba login offline lokal...</div>`;
      }
    }

    // 2. Fallback / Mode Offline Lokal
    if (state.authMode === 'register') {
      if (localUsers.some((u) => u.email === email)) {
        alertBox.innerHTML = '<div class="alert alert-error">Email sudah terdaftar secara lokal di perangkat ini.</div>';
        return;
      }
      const role = localUsers.length === 0 ? 'Pemilik' : 'Editor';
      const newUser = { id: window.familyUuid('U'), email, name, role, passHash };
      localUsers.push(newUser);
      await db.setMeta('localUsers', localUsers);
      state.currentUser = { id: newUser.id, email, name, role };
    } else {
      const found = localUsers.find((u) => u.email === email && u.passHash === passHash);
      if (!found) {
        alertBox.innerHTML = '<div class="alert alert-error">Email atau kata sandi tidak cocok (atau belum terdaftar di perangkat ini).</div>';
        return;
      }
      state.currentUser = { id: found.id, email: found.email, name: found.name, role: found.role };
    }

    await db.setMeta('currentUser', state.currentUser);
    await db.setMeta('sessionActive', true);
    updateUserUI();
    closeAuthOverlay();
    showToast(`Masuk sebagai ${state.currentUser.name} (${state.currentUser.role})`);
    await postLoginFlow();
  }

  async function postLoginFlow() {
    await refresh();
    if (state.snap.persons.length === 0) {
      document.getElementById('welcome-modal').classList.add('open');
    } else {
      setTimeout(fitTree, 100);
    }
  }

  /* ================== REFRESH & SYNC INDICATORS ================== */
  async function refresh() {
    state.snap = await db.getSnapshot();
    const title = state.snap.meta.treeName || 'Pohon Keluarga';
    document.getElementById('tree-title').textContent = title;
    updateUserUI();
    updateSyncIndicators();
    renderTree();
    renderList();
    renderRelationSelects();
    renderHistory();
    if (state.selectedId) {
      const stillExists = state.snap.persons.find((p) => p.id === state.selectedId);
      if (stillExists) renderDrawer(stillExists);
      else closeDrawer();
    }
  }

  async function updateSyncIndicators(customState, detail) {
    const pill = document.getElementById('sync-pill');
    const text = document.getElementById('sync-pill-text');
    const banner = document.getElementById('offline-banner');
    const badge = document.getElementById('offline-queue-badge');
    const pending = state.snap.syncQueue ? state.snap.syncQueue.length : 0;
    const gasUrl = await db.getGasUrl();
    const online = db.isOnline();

    badge.textContent = `${pending} menunggu`;

    if (!online) {
      pill.className = 'status-pill offline';
      text.textContent = pending > 0 ? `Offline (${pending} antre)` : 'Offline · Lokal';
      banner.classList.add('show');
      return;
    }

    banner.classList.remove('show');
    if (customState === 'syncing') {
      pill.className = 'status-pill syncing';
      text.textContent = `Menyinkronkan (${(detail && detail.pending) || pending})...`;
    } else if (customState === 'error') {
      pill.className = 'status-pill error';
      text.textContent = `Gagal sinkron (${pending} antre)`;
    } else if (!gasUrl) {
      pill.className = 'status-pill local';
      text.textContent = pending > 0 ? `Lokal (${pending} siap)` : 'Mode Lokal';
    } else if (pending > 0) {
      pill.className = 'status-pill offline';
      text.textContent = `Menunggu (${pending})`;
    } else {
      pill.className = 'status-pill online';
      text.textContent = 'Sinkron ✓';
    }
  }

  /* ================== TREE RENDERING ================== */
  function renderTree() {
    const { persons, parentChild, unions, meta } = state.snap;
    const rootId = meta.rootPersonId || (persons[0] && persons[0].id);
    const svg = document.getElementById('tree-svg');
    const bandsEl = document.getElementById('tree-bands');
    const nodesEl = document.getElementById('tree-nodes');
    const stage = document.getElementById('tree-stage');

    if (persons.length === 0) {
      svg.innerHTML = '';
      bandsEl.innerHTML = '';
      nodesEl.innerHTML = `<div style="position:absolute;left:80px;top:120px;background:#fff;border:1px dashed var(--border);padding:24px;border-radius:16px;max-width:340px;text-align:center;">
        <h3 style="margin-top:0;color:var(--primary);">Pohon masih kosong</h3>
        <p style="color:var(--text-muted);font-size:0.88rem;">Mulai dari orang termuda (Generasi 1), lalu naik menambahkan orang tua dan leluhur.</p>
        ${canEdit() ? `<button class="btn btn-primary" onclick="document.getElementById('btn-add-root-or-person').click()">+ Tambah Orang Awal</button>` : ''}
      </div>`;
      stage.style.width = '800px';
      stage.style.height = '500px';
      applyTransform();
      return;
    }

    const layout = G.computeTreeLayout(rootId, persons, parentChild, unions, state.collapsedIds);
    state.lastLayout = layout;

    stage.style.width = layout.width + 'px';
    stage.style.height = layout.height + 'px';
    svg.setAttribute('width', layout.width);
    svg.setAttribute('height', layout.height);

    let svgHtml = '';
    // Garis pasangan (menikah / wafat / cerai putus-putus + label Cerai)
    layout.unionLines.forEach((ul) => {
      const y = ul.p1.cy;
      const midX = (ul.p1.cx + ul.p2.cx) / 2;
      if (ul.status === 'cerai') {
        svgHtml += `<line x1="${ul.p1.cx}" y1="${y}" x2="${ul.p2.cx}" y2="${y}" stroke="#b42318" stroke-width="2.5" stroke-dasharray="7,5" />`;
        svgHtml += `<rect x="${midX - 22}" y="${y - 10}" width="44" height="19" rx="9" fill="#feeceb" stroke="#b42318" stroke-width="1.2" />`;
        svgHtml += `<text x="${midX}" y="${y + 3}" text-anchor="middle" font-size="10" font-weight="700" fill="#b42318">Cerai</text>`;
      } else {
        const color = ul.status === 'wafat' ? '#8b8579' : '#b87333';
        svgHtml += `<line x1="${ul.p1.cx}" y1="${y}" x2="${ul.p2.cx}" y2="${y}" stroke="${color}" stroke-width="2.8" />`;
        svgHtml += `<circle cx="${midX}" cy="${y}" r="5" fill="${color}" stroke="#fff" stroke-width="1.8" />`;
      }
    });

    // Garis keturunan: jika menikah turun tepat dari TENGAH Ayah & Ibu (milik bersama)
    layout.edges.forEach((ed) => {
      const x1 = ed.from.cx;
      const y1 = ed.from.cy;
      const x2 = ed.to.cx;
      const y2 = ed.to.cy;
      const barY = y1 + (y2 - y1) * (ed.isCenter ? 0.62 : 0.48);

      let stroke = '#3f6e60';
      let dash = '';
      if (ed.relationType !== 'kandung') {
        stroke = '#a16207';
        dash = 'stroke-dasharray="5,4"';
      } else if (ed.style === 'divorced-shared') {
        stroke = '#8b5e57';
        dash = 'stroke-dasharray="5,4"';
      } else if (ed.style === 'divorced-custody') {
        stroke = '#b42318';
        dash = 'stroke-dasharray="6,4"';
      }

      svgHtml += `<path d="M ${x1} ${y1} L ${x1} ${barY} L ${x2} ${barY} L ${x2} ${y2}" fill="none" stroke="${stroke}" stroke-width="2.2" stroke-linejoin="round" ${dash} />`;

      if (ed.custodyLabel) {
        const lx = (x1 + x2) / 2;
        const ly = barY;
        const w = 62;
        svgHtml += `<rect x="${lx - w / 2}" y="${ly - 9}" width="${w}" height="18" rx="8" fill="#fef3c7" stroke="#b45309" stroke-width="1" />`;
        svgHtml += `<text x="${lx}" y="${ly + 3}" text-anchor="middle" font-size="9.5" font-weight="700" fill="#92400e">${ed.custodyLabel}</text>`;
      }
    });
    svg.innerHTML = svgHtml;

    bandsEl.innerHTML = layout.genBands.map((b) => {
      const lbl = G.getGenerationLabel(b.gen, state.lang);
      return `<div class="gen-band-label" style="top:${b.y + 38}px;">Gen ${b.gen} · ${escapeHtml(lbl)}</div>`;
    }).join('');

    const q = state.searchQuery.trim().toLowerCase();

    nodesEl.innerHTML = layout.nodes.map((node) => {
      const p = node.person;
      const displayName = G.formatDisplayName(p);
      const isMatch = q && (
        displayName.toLowerCase().includes(q) ||
        (p.nickname || '').toLowerCase().includes(q) ||
        (p.birthPlace || '').toLowerCase().includes(q)
      );
      const dimStyle = q && !isMatch ? 'opacity:0.35;' : '';
      const matchStyle = isMatch ? 'outline:3px solid #f59e0b;' : '';
      const classes = [
        'person-card',
        `gender-${p.gender || 'X'}`,
        p.isUnknown ? 'unknown' : '',
        p.id === rootId ? 'is-root' : '',
        p.id === state.selectedId ? 'selected' : ''
      ].filter(Boolean).join(' ');

      const collapseBtn = node.hasParents
        ? `<button class="card-collapse-btn" data-collapse="${p.id}" title="${node.isCollapsed ? 'Tampilkan leluhur' : 'Lipat cabang leluhur'}">${node.isCollapsed ? '▸' : '▾'}</button>`
        : '';

      const addParentBtn = canEdit()
        ? `<button class="card-add-parent" data-add-parent="${p.id}" title="Tambah orang tua di atas kartu ini">${t('addParent')}</button>`
        : '';

      return `
        <div class="${classes}" data-id="${p.id}" style="left:${node.x}px; top:${node.y}px; ${dimStyle}${matchStyle}">
          ${addParentBtn}
          ${collapseBtn}
          <div class="card-header">
            <div class="avatar ${p.gender || 'X'}">${escapeHtml(getInitials(p))}</div>
            <div class="card-titles">
              <div class="card-name" title="${escapeHtml(displayName)}">${escapeHtml(displayName)}</div>
              <div class="card-sub">${escapeHtml(p.nickname || p.parentSuffix || p.birthPlace || '—')}</div>
            </div>
          </div>
          <div class="card-footer">
            <span>${escapeHtml(G.formatYears(p))}</span>
            <span>
              ${(() => {
                const pEdges = (state.snap.parentChild || []).filter((e) => e.childId === p.id);
                const c = pEdges.find((e) => e.custody === 'ayah' || e.custody === 'ibu');
                if (c) return `<span class="chip" style="background:#fef3c7;color:#92400e;">${c.custody === 'ayah' ? 'Ikut Ayah' : 'Ikut Ibu'}</span> `;
                return '';
              })()}
              ${p.id === rootId ? '<span class="chip chip-root">Gen 1</span>' : ''}
              ${p.isUnknown ? '' : (p.isAlive ? '<span class="chip chip-alive">Hidup</span>' : '<span class="chip chip-deceased">Wafat</span>')}
            </span>
          </div>
        </div>`;
    }).join('');
  }

  function applyTransform() {
    document.getElementById('tree-stage').style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`;
  }

  function fitTree() {
    const view = document.getElementById('view-tree');
    if (!state.lastLayout) return;
    const vw = view.clientWidth || window.innerWidth;
    const vh = view.clientHeight || (window.innerHeight - 120);
    const scaleX = (vw - 40) / state.lastLayout.width;
    const scaleY = (vh - 60) / state.lastLayout.height;
    state.zoom = Math.max(0.45, Math.min(1.05, Math.min(scaleX, scaleY)));
    state.panX = (vw - state.lastLayout.width * state.zoom) / 2;
    state.panY = (vh - state.lastLayout.height * state.zoom) / 2;
    applyTransform();
  }

  /* ================== DETAIL DRAWER ================== */
  function openDrawer(personId) {
    state.selectedId = personId;
    const person = state.snap.persons.find((p) => p.id === personId);
    if (!person) return;
    renderDrawer(person);
    document.getElementById('person-drawer').classList.add('open');
    renderTree();
  }

  function closeDrawer() {
    state.selectedId = null;
    document.getElementById('person-drawer').classList.remove('open');
    renderTree();
  }

  function renderDrawer(p) {
    const { persons, parentChild, unions, meta } = state.snap;
    const adj = G.buildAdjacency(persons, parentChild, unions);
    const rootId = meta.rootPersonId || (persons[0] && persons[0].id);
    const gens = G.computeGenerations(rootId, persons, parentChild, unions);
    const g = gens.get(p.id) || 1;
    const editable = canEdit();

    document.getElementById('drawer-title').textContent = G.formatDisplayName(p);

    const parents = (adj.parentsOf.get(p.id) || []).map((x) => ({ person: adj.byId.get(x.id), edge: x })).filter((x) => x.person);
    const children = (adj.childrenOf.get(p.id) || []).map((x) => ({ person: adj.byId.get(x.id), edge: x })).filter((x) => x.person);
    const spouses = (adj.spousesOf.get(p.id) || []).map((x) => ({ person: adj.byId.get(x.id), union: x.union })).filter((x) => x.person);

    const body = document.getElementById('drawer-body');
    body.innerHTML = `
      <div style="display:flex; align-items:center; gap:12px; margin-bottom:14px;">
        <div class="avatar ${p.gender || 'X'}" style="width:52px;height:52px;font-size:1.1rem;">${escapeHtml(getInitials(p))}</div>
        <div>
          <div style="font-weight:800;font-size:1.05rem;">${escapeHtml(G.formatDisplayName(p))}</div>
          <div style="font-size:0.82rem;color:var(--text-muted);">Gen ${g} · ${escapeHtml(G.getGenerationLabel(g, state.lang))}</div>
        </div>
      </div>

      ${editable ? `
      <div class="rel-actions">
        <button class="btn btn-primary btn-sm" id="drw-add-parent">↑ + Orang Tua</button>
        <button class="btn btn-sm" id="drw-add-spouse">♡ + Pasangan</button>
        <button class="btn btn-sm" id="drw-add-child">↓ + Anak</button>
        <button class="btn btn-sm" id="drw-add-sibling">↔ + Saudara</button>
      </div>` : '<div class="alert alert-info">Peran Anda: <b>Pembaca</b> (hanya lihat).</div>'}

      <div style="background:var(--bg);border:1px solid var(--border);border-radius:12px;padding:12px;margin-bottom:14px;font-size:0.86rem;">
        <div><b>Panggilan:</b> ${escapeHtml(p.nickname || '—')}</div>
        <div><b>Lahir:</b> ${escapeHtml(p.birthDate || '—')} ${p.birthPlace ? '· ' + escapeHtml(p.birthPlace) : ''}</div>
        <div><b>Status:</b> ${p.isAlive ? 'Masih hidup' : 'Wafat'}${!p.isAlive && p.deathDate ? ' (' + escapeHtml(p.deathDate) + ')' : ''}</div>
        ${p.burialPlace ? `<div><b>Makam:</b> ${escapeHtml(p.burialPlace)}</div>` : ''}
        ${p.parentSuffix ? `<div><b>Bin/Binti:</b> ${escapeHtml(p.parentSuffix)}</div>` : ''}
        ${p.bio ? `<div style="margin-top:6px;color:var(--text-muted);">${escapeHtml(p.bio)}</div>` : ''}
      </div>

      <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:16px;">
        <button class="btn btn-sm" id="drw-lineage">Lihat Silsilah Lengkap</button>
        ${editable ? `<button class="btn btn-sm" id="drw-edit">✎ Ubah</button>` : ''}
        ${editable && p.id !== rootId ? '<button class="btn btn-sm" id="drw-set-root">Jadikan Gen 1</button>' : ''}
        ${editable ? `<button class="btn btn-danger btn-sm" id="drw-delete">Hapus</button>` : ''}
      </div>

      <h3 style="font-size:0.88rem;margin:10px 0 6px;">Orang Tua (${parents.length})</h3>
      ${parents.length ? parents.map((x) => `
        <div class="rel-list-item">
          <span style="cursor:pointer;font-weight:600;" data-jump="${x.person.id}">${escapeHtml(G.formatDisplayName(x.person))} <small style="color:var(--text-muted);">(${x.edge.relationType}${x.edge.custody === 'ayah' ? ' · Ikut Ayah' : x.edge.custody === 'ibu' ? ' · Ikut Ibu' : ''})</small></span>
          ${editable ? `<button class="btn btn-sm" data-del-edge="${x.edge.edgeId}">Lepas</button>` : ''}
        </div>`).join('') : '<div style="font-size:0.8rem;color:var(--text-muted);">Belum tercatat.</div>'}

      <h3 style="font-size:0.88rem;margin:14px 0 6px;">Pasangan (${spouses.length})</h3>
      ${spouses.length ? spouses.map((x) => `
        <div class="rel-list-item">
          <span style="cursor:pointer;font-weight:600;" data-jump="${x.person.id}">${escapeHtml(G.formatDisplayName(x.person))} <small style="color:${x.union.status === 'cerai' ? '#b42318' : 'var(--text-muted)'};">(${x.union.status === 'cerai' ? 'Cerai' : x.union.status === 'wafat' ? 'Wafat' : 'Menikah'})</small></span>
          ${editable ? `<span style="display:flex;gap:4px;"><button class="btn btn-sm" data-edit-union="${x.union.id}">Status</button><button class="btn btn-sm" data-del-union="${x.union.id}">Lepas</button></span>` : ''}
        </div>`).join('') : '<div style="font-size:0.8rem;color:var(--text-muted);">Belum tercatat.</div>'}

      <h3 style="font-size:0.88rem;margin:14px 0 6px;">Anak (${children.length})</h3>
      ${children.length ? children.map((x) => `
        <div class="rel-list-item">
          <span style="cursor:pointer;font-weight:600;" data-jump="${x.person.id}">${escapeHtml(G.formatDisplayName(x.person))} <small style="color:var(--text-muted);">(${x.edge.relationType})</small></span>
          ${editable ? `<button class="btn btn-sm" data-del-edge="${x.edge.edgeId}">Lepas</button>` : ''}
        </div>`).join('') : '<div style="font-size:0.8rem;color:var(--text-muted);">Belum tercatat.</div>'}
    `;

    document.getElementById('drw-lineage').onclick = () => {
      document.getElementById('lineage-name-input').value = p.fullName || '';
      document.getElementById('lineage-dob-input').value = p.birthDate || '';
      switchTab('lineage');
      runLineageCheck();
    };

    if (editable) {
      document.getElementById('drw-add-parent').onclick = () => openPersonModal('add-parent', p.id);
      document.getElementById('drw-add-spouse').onclick = () => openPersonModal('add-spouse', p.id);
      document.getElementById('drw-add-child').onclick = () => openPersonModal('add-child', p.id);
      document.getElementById('drw-add-sibling').onclick = () => openPersonModal('add-sibling', p.id);
      document.getElementById('drw-edit').onclick = () => openPersonModal('edit', p.id);
      const setRootBtn = document.getElementById('drw-set-root');
      if (setRootBtn) {
        setRootBtn.onclick = async () => {
          await db.mutate('meta', 'UPSERT', { key: 'rootPersonId', value: p.id }, `Ubah Orang Awal (Gen 1) ke ${G.formatDisplayName(p)}`);
          showToast('Generasi dihitung ulang dari ' + G.formatDisplayName(p));
          setTimeout(fitTree, 100);
        };
      }
      document.getElementById('drw-delete').onclick = async () => {
        if (!confirm(`Hapus "${G.formatDisplayName(p)}" dari pohon keluarga?`)) return;
        await db.mutate('persons', 'DELETE', p, `Hapus anggota: ${G.formatDisplayName(p)}`);
        closeDrawer();
        showToast('Anggota dihapus.');
      };
    }

    body.querySelectorAll('[data-jump]').forEach((el) => { el.onclick = () => openDrawer(el.getAttribute('data-jump')); });
    body.querySelectorAll('[data-del-edge]').forEach((el) => {
      el.onclick = async () => {
        const edge = state.snap.parentChild.find((e) => e.id === el.getAttribute('data-del-edge'));
        if (edge) { await db.mutate('parentChild', 'DELETE', edge, 'Lepas relasi orang tua–anak'); showToast('Relasi dilepas.'); }
      };
    });
    body.querySelectorAll('[data-edit-union]').forEach((el) => {
      el.onclick = () => openUnionModal(el.getAttribute('data-edit-union'));
    });
    body.querySelectorAll('[data-del-union]').forEach((el) => {
      el.onclick = async () => {
        const u = state.snap.unions.find((x) => x.id === el.getAttribute('data-del-union'));
        if (u) { await db.mutate('unions', 'DELETE', u, 'Lepas relasi pernikahan'); showToast('Relasi pasangan dilepas.'); }
      };
    });
  }

  /* ================== AUTO LINEAGE CHECKER & OCR KTP (v2) ================== */
  function applyOcrResultToLineage(parsed) {
    state.lastOcrResult = parsed;
    if (parsed.fullName) document.getElementById('lineage-name-input').value = parsed.fullName;
    if (parsed.birthDate) document.getElementById('lineage-dob-input').value = parsed.birthDate;

    const infoEl = document.getElementById('lineage-ocr-parsed-info');
    infoEl.innerHTML = `
      <div class="alert alert-info">
        <b>Hasil Pembacaan KTP:</b>
        Nama: <b>${escapeHtml(parsed.fullName || 'Tidak terbaca')}</b> ·
        Tgl Lahir: <b>${escapeHtml(parsed.birthDate || 'Tidak terbaca')}</b> ·
        Tempat: <b>${escapeHtml(parsed.birthPlace || '—')}</b> ·
        JK: <b>${parsed.gender === 'L' ? 'Laki-laki' : parsed.gender === 'P' ? 'Perempuan' : '—'}</b>
        ${parsed.nikMasked ? ` · NIK: <code>${escapeHtml(parsed.nikMasked)}</code> (disamarkan)` : ''}
      </div>
    `;

    const addBtn = document.getElementById('btn-add-from-ocr');
    addBtn.style.display = canEdit() ? 'inline-flex' : 'none';
    runLineageCheck();
  }

  function runLineageCheck() {
    const qName = document.getElementById('lineage-name-input').value.trim();
    const qDob = document.getElementById('lineage-dob-input').value.trim();
    const out = document.getElementById('lineage-results');

    if (!qName && !qDob) {
      out.innerHTML = '<div class="card-box"><div class="alert alert-warn" style="margin:0;">Masukkan Nama Lengkap atau Tanggal/Tahun Lahir terlebih dahulu (atau scan KTP).</div></div>';
      return;
    }

    const matches = G.findLineageMatches(qName, qDob, state.snap.persons);
    const rootId = state.snap.meta.rootPersonId || (state.snap.persons[0] && state.snap.persons[0].id);

    if (matches.length === 0) {
      out.innerHTML = `
        <div class="card-box">
          <div class="alert alert-warn" style="margin-bottom:10px;">
            Tidak ditemukan anggota yang cocok dengan <b>${escapeHtml(qName || qDob)}</b> di dalam pohon keluarga ini.
          </div>
          ${canEdit() ? `<button class="btn btn-primary btn-sm" id="btn-lineage-add-missing">+ Tambahkan "${escapeHtml(qName || 'Anggota Baru')}" ke Pohon</button>` : ''}
        </div>`;
      const btn = document.getElementById('btn-lineage-add-missing');
      if (btn) {
        btn.onclick = () => {
          openPersonModal('add-root');
          if (qName) document.getElementById('pf-fullName').value = qName;
          if (qDob) document.getElementById('pf-birthDate').value = G.normalizeDateIso(qDob);
        };
      }
      return;
    }

    out.innerHTML = matches.map((m) => {
      const lineage = G.buildFullLineage(m.person.id, state.snap.persons, state.snap.parentChild, state.snap.unions, state.lang);
      const relToRoot = rootId ? G.findRelationship(rootId, m.person.id, state.snap.persons, state.snap.parentChild, state.snap.unions, state.lang) : null;

      const upHtml = lineage.ancestorLevels.length
        ? lineage.ancestorLevels.map((lvl) => `
            <div class="lineage-step">
              <div class="lineage-level-title">↑ ${escapeHtml(lvl.label)}</div>
              <div class="lineage-chips">
                ${lvl.members.map((x) => `<span class="lineage-chip" data-jump-tree="${x.person.id}">${escapeHtml(G.formatDisplayName(x.person))} <small style="color:var(--text-muted);">(${x.relationType})</small></span>`).join('')}
              </div>
            </div>`).join('')
        : '<div style="font-size:0.84rem;color:var(--text-muted);">Belum ada data leluhur di atasnya.</div>';

      const downHtml = lineage.descendantLevels.length
        ? lineage.descendantLevels.map((lvl) => `
            <div class="lineage-step down">
              <div class="lineage-level-title" style="color:var(--accent);">↓ ${escapeHtml(lvl.label)}</div>
              <div class="lineage-chips">
                ${lvl.members.map((x) => `<span class="lineage-chip" data-jump-tree="${x.person.id}">${escapeHtml(G.formatDisplayName(x.person))}</span>`).join('')}
              </div>
            </div>`).join('')
        : '<div style="font-size:0.84rem;color:var(--text-muted);">Belum ada data keturunan di bawahnya.</div>';

      return `
        <div class="card-box">
          <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px; flex-wrap:wrap;">
            <div>
              <span class="match-badge">${escapeHtml(m.matchLabel)} (${m.score}%)</span>
              <h3 style="margin:6px 0 2px; font-size:1.15rem;">${escapeHtml(G.formatDisplayName(m.person))}</h3>
              <div style="font-size:0.84rem; color:var(--text-muted);">
                ${escapeHtml(G.formatYears(m.person))} ${m.person.birthPlace ? '· ' + escapeHtml(m.person.birthPlace) : ''}
                ${relToRoot && relToRoot.found ? ` · Hubungan dgn Gen 1: <b>${escapeHtml(relToRoot.label)}</b>` : ''}
              </div>
            </div>
            <button class="btn btn-primary btn-sm" data-jump-tree="${m.person.id}">Lihat di Pohon</button>
          </div>

          <h4 style="margin:14px 0 4px; font-size:0.88rem; color:var(--primary);">Urutan Silsilah ke Atas (Leluhur)</h4>
          <div class="lineage-timeline">${upHtml}</div>

          ${lineage.spouses.length || lineage.siblings.length ? `
            <div class="grid-2" style="margin-top:10px;">
              <div>
                <h4 style="margin:6px 0 4px; font-size:0.84rem;">Pasangan (${lineage.spouses.length})</h4>
                <div class="lineage-chips">${lineage.spouses.map((s) => `<span class="lineage-chip" data-jump-tree="${s.person.id}">${escapeHtml(G.formatDisplayName(s.person))}</span>`).join('') || '—'}</div>
              </div>
              <div>
                <h4 style="margin:6px 0 4px; font-size:0.84rem;">Saudara (${lineage.siblings.length})</h4>
                <div class="lineage-chips">${lineage.siblings.map((s) => `<span class="lineage-chip" data-jump-tree="${s.id}">${escapeHtml(G.formatDisplayName(s))}</span>`).join('') || '—'}</div>
              </div>
            </div>` : ''}

          <h4 style="margin:14px 0 4px; font-size:0.88rem; color:var(--accent);">Urutan Silsilah ke Bawah (Keturunan)</h4>
          <div class="lineage-timeline" style="border-color:var(--accent);">${downHtml}</div>
        </div>`;
    }).join('');

    out.querySelectorAll('[data-jump-tree]').forEach((el) => {
      el.onclick = () => {
        switchTab('tree');
        openDrawer(el.getAttribute('data-jump-tree'));
      };
    });
  }

  /* ================== LIST, RELATION & HISTORY ================== */
  function renderList() {
    const { persons, parentChild, unions, meta } = state.snap;
    const rootId = meta.rootPersonId || (persons[0] && persons[0].id);
    const gens = G.computeGenerations(rootId, persons, parentChild, unions);
    const maxGen = persons.length ? Math.max(...persons.map((p) => gens.get(p.id) || 1)) : 0;
    const aliveCount = persons.filter((p) => p.isAlive && !p.isUnknown).length;
    const unknownCount = persons.filter((p) => p.isUnknown).length;

    document.getElementById('summary-stats').innerHTML = `
      <div class="stat-card"><div class="val">${persons.length}</div><div class="lbl">Total Anggota</div></div>
      <div class="stat-card"><div class="val">${maxGen}</div><div class="lbl">Tingkat Generasi</div></div>
      <div class="stat-card"><div class="val">${aliveCount}</div><div class="lbl">Masih Hidup</div></div>
      <div class="stat-card"><div class="val">${unknownCount}</div><div class="lbl">Belum Lengkap</div></div>
    `;

    const q = state.searchQuery.trim().toLowerCase();
    const filtered = persons.filter((p) => {
      if (!q) return true;
      return G.formatDisplayName(p).toLowerCase().includes(q) ||
        (p.nickname || '').toLowerCase().includes(q) ||
        (p.birthPlace || '').toLowerCase().includes(q);
    }).sort((a, b) => (gens.get(b.id) || 1) - (gens.get(a.id) || 1));

    document.getElementById('member-tbody').innerHTML = filtered.map((p) => {
      const g = gens.get(p.id) || 1;
      return `<tr>
        <td><b>${escapeHtml(G.formatDisplayName(p))}</b>${p.nickname ? `<br><small style="color:var(--text-muted);">${escapeHtml(p.nickname)}</small>` : ''}</td>
        <td>Gen ${g} <small style="color:var(--text-muted);">(${escapeHtml(G.getGenerationLabel(g, state.lang))})</small></td>
        <td>${escapeHtml(G.formatYears(p))}</td>
        <td>${escapeHtml(p.birthPlace || '—')}</td>
        <td>${p.isUnknown ? '<span class="chip">Belum diketahui</span>' : (p.isAlive ? '<span class="chip chip-alive">Hidup</span>' : '<span class="chip chip-deceased">Wafat</span>')}</td>
        <td><button class="btn btn-sm" data-open-person="${p.id}">Lihat</button></td>
      </tr>`;
    }).join('') || '<tr><td colspan="6" style="text-align:center;color:var(--text-muted);">Tidak ada anggota cocok.</td></tr>';

    document.querySelectorAll('[data-open-person]').forEach((btn) => {
      btn.onclick = () => { switchTab('tree'); openDrawer(btn.getAttribute('data-open-person')); };
    });
  }

  function renderRelationSelects() {
    const selA = document.getElementById('rel-person-a');
    const selB = document.getElementById('rel-person-b');
    const prevA = selA.value;
    const prevB = selB.value;
    const opts = state.snap.persons.map((p) => `<option value="${p.id}">${escapeHtml(G.formatDisplayName(p))}</option>`).join('');
    selA.innerHTML = opts;
    selB.innerHTML = opts;
    if (prevA) selA.value = prevA;
    if (prevB) selB.value = prevB;
    else if (state.snap.persons.length > 1) selB.selectedIndex = state.snap.persons.length - 1;
  }

  async function renderHistory() {
    const gasUrl = await db.getGasUrl();
    const lastSync = state.snap.meta.lastSyncAt ? new Date(state.snap.meta.lastSyncAt).toLocaleString('id-ID') : 'Belum pernah';
    const queue = state.snap.syncQueue || [];

    document.getElementById('sync-summary').innerHTML = `
      <div class="alert ${queue.length > 0 ? 'alert-warn' : 'alert-ok'}">
        <b>Koneksi:</b> ${db.isOnline() ? 'Online' : 'Offline'} ·
        <b>Backend GAS:</b> ${gasUrl ? 'Terhubung' : 'Belum diatur (Mode Lokal)'} ·
        <b>Sinkron terakhir:</b> ${escapeHtml(lastSync)} ·
        <b>Antrean menunggu:</b> ${queue.length}
      </div>
    `;

    document.getElementById('queue-list').innerHTML = queue.length > 0
      ? queue.map((op) => `<div class="rel-list-item"><span><b>${escapeHtml(op.action)}</b> · ${escapeHtml(op.summary || op.entity)}</span><small style="color:var(--text-muted);">${new Date(op.createdAt).toLocaleTimeString('id-ID')}</small></div>`).join('')
      : '<div style="font-size:0.84rem;color:var(--text-muted);">Tidak ada perubahan lokal yang tertunda.</div>';

    const logs = state.snap.auditLog || [];
    document.getElementById('audit-list').innerHTML = logs.length > 0
      ? logs.slice(0, 60).map((l) => `
        <div class="rel-list-item">
          <div>
            <b>${escapeHtml(l.summary || l.action)}</b>
            <div style="font-size:0.75rem;color:var(--text-muted);">${escapeHtml(l.userEmail || 'lokal')} · ${l.timestamp ? new Date(l.timestamp).toLocaleString('id-ID') : ''}</div>
          </div>
          <span class="chip">${escapeHtml(l.action)}</span>
        </div>`).join('')
      : '<div style="font-size:0.84rem;color:var(--text-muted);">Belum ada riwayat perubahan.</div>';
  }

  /* ================== PERSON MODAL ================== */
  function openPersonModal(mode, targetId = null, prefill = null) {
    if (!canEdit()) {
      showToast('Akun Anda berperan Pembaca (hanya lihat).');
      return;
    }
    const modal = document.getElementById('person-modal');
    const title = document.getElementById('person-modal-title');
    const alertBox = document.getElementById('person-modal-alert');
    const relBox = document.getElementById('pf-relation-box');
    alertBox.innerHTML = '';
    document.getElementById('modal-ocr-status').textContent = '';

    document.getElementById('pf-mode').value = mode;
    document.getElementById('pf-target-id').value = targetId || '';
    document.getElementById('pf-id').value = '';
    document.getElementById('pf-fullName').value = '';
    document.getElementById('pf-fullName').disabled = false;
    document.getElementById('pf-nickname').value = '';
    document.getElementById('pf-gender').value = 'L';
    document.getElementById('pf-title').value = '';
    document.getElementById('pf-clan').value = '';
    document.getElementById('pf-birthDate').value = '';
    document.getElementById('pf-birthPlace').value = '';
    document.getElementById('pf-parentSuffix').value = '';
    document.getElementById('pf-isAlive').checked = true;
    document.getElementById('pf-deathDate').value = '';
    document.getElementById('pf-burialPlace').value = '';
    document.getElementById('pf-bio').value = '';
    document.getElementById('pf-unknown').checked = false;
    document.getElementById('pf-death-fields').style.display = 'none';
    relBox.style.display = (mode === 'add-parent' || mode === 'add-child') ? 'block' : 'none';
    document.getElementById('pf-custody-wrap').style.display = (mode === 'add-child') ? 'block' : 'none';
    document.getElementById('pf-custody').value = 'keduanya';
    document.getElementById('pf-union-box').style.display = (mode === 'add-spouse') ? 'block' : 'none';
    document.getElementById('pf-union-status').value = 'menikah';
    document.getElementById('pf-union-start').value = '';
    document.getElementById('pf-union-end').value = '';
    document.getElementById('pf-union-end-wrap').style.display = 'none';

    const target = targetId ? state.snap.persons.find((p) => p.id === targetId) : null;

    if (mode === 'edit' && target) {
      title.textContent = 'Ubah Profil Anggota';
      document.getElementById('pf-id').value = target.id;
      document.getElementById('pf-unknown').checked = !!target.isUnknown;
      document.getElementById('pf-fullName').value = target.isUnknown ? '' : (target.fullName || '');
      document.getElementById('pf-fullName').disabled = !!target.isUnknown;
      document.getElementById('pf-nickname').value = target.nickname || '';
      document.getElementById('pf-gender').value = target.gender || 'X';
      document.getElementById('pf-title').value = target.title || '';
      document.getElementById('pf-clan').value = target.clan || '';
      document.getElementById('pf-birthDate').value = /^\d{4}-\d{2}-\d{2}$/.test(target.birthDate || '') ? target.birthDate : '';
      document.getElementById('pf-birthPlace').value = target.birthPlace || '';
      document.getElementById('pf-parentSuffix').value = target.parentSuffix || '';
      document.getElementById('pf-isAlive').checked = target.isAlive !== false;
      document.getElementById('pf-deathDate').value = /^\d{4}-\d{2}-\d{2}$/.test(target.deathDate || '') ? target.deathDate : '';
      document.getElementById('pf-burialPlace').value = target.burialPlace || '';
      document.getElementById('pf-bio').value = target.bio || '';
      document.getElementById('pf-death-fields').style.display = target.isAlive === false ? 'grid' : 'none';
    } else if (mode === 'add-parent' && target) {
      title.textContent = `Tambah Orang Tua dari ${G.formatDisplayName(target)}`;
    } else if (mode === 'add-spouse' && target) {
      title.textContent = `Tambah Pasangan dari ${G.formatDisplayName(target)}`;
      document.getElementById('pf-gender').value = target.gender === 'L' ? 'P' : 'L';
    } else if (mode === 'add-child' && target) {
      title.textContent = `Tambah Anak dari ${G.formatDisplayName(target)}`;
    } else if (mode === 'add-sibling' && target) {
      title.textContent = `Tambah Saudara dari ${G.formatDisplayName(target)}`;
    } else {
      title.textContent = state.snap.persons.length === 0 ? 'Orang Awal (Generasi 1)' : 'Tambah Anggota Baru';
    }

    if (prefill) {
      if (prefill.fullName) document.getElementById('pf-fullName').value = prefill.fullName;
      if (prefill.gender) document.getElementById('pf-gender').value = prefill.gender;
      if (prefill.birthDate) document.getElementById('pf-birthDate').value = prefill.birthDate;
      if (prefill.birthPlace) document.getElementById('pf-birthPlace').value = prefill.birthPlace;
      if (prefill.address) document.getElementById('pf-bio').value = 'Alamat KTP: ' + prefill.address;
    }

    modal.classList.add('open');
  }

  function closePersonModal() {
    document.getElementById('person-modal').classList.remove('open');
  }

  async function savePersonModal() {
    const mode = document.getElementById('pf-mode').value;
    const targetId = document.getElementById('pf-target-id').value;
    const isUnknown = document.getElementById('pf-unknown').checked;
    const fullNameRaw = document.getElementById('pf-fullName').value.trim();
    const alertBox = document.getElementById('person-modal-alert');

    if (!isUnknown && !fullNameRaw) {
      alertBox.innerHTML = '<div class="alert alert-error">Nama lengkap wajib diisi, atau centang "Data belum diketahui".</div>';
      return;
    }

    const existingId = document.getElementById('pf-id').value;
    const isAlive = document.getElementById('pf-isAlive').checked;
    const personRecord = {
      id: existingId || window.familyUuid('P'),
      fullName: isUnknown ? 'Belum diketahui' : fullNameRaw,
      nickname: document.getElementById('pf-nickname').value.trim(),
      gender: document.getElementById('pf-gender').value,
      title: document.getElementById('pf-title').value.trim(),
      clan: document.getElementById('pf-clan').value.trim(),
      birthDate: document.getElementById('pf-birthDate').value.trim(),
      birthPlace: document.getElementById('pf-birthPlace').value.trim(),
      parentSuffix: document.getElementById('pf-parentSuffix').value.trim(),
      isAlive: isUnknown ? false : isAlive,
      deathDate: isAlive ? '' : document.getElementById('pf-deathDate').value.trim(),
      burialPlace: isAlive ? '' : document.getElementById('pf-burialPlace').value.trim(),
      bio: document.getElementById('pf-bio').value.trim(),
      photoUrl: '',
      isUnknown,
      isRoot: state.snap.persons.length === 0
    };

    const dups = G.findPossibleDuplicates(personRecord, state.snap.persons, existingId || null);
    if (dups.length > 0 && !savePersonModal._dupWarned) {
      savePersonModal._dupWarned = true;
      alertBox.innerHTML = `<div class="alert alert-warn">Kemungkinan data ganda dengan: <b>${escapeHtml(dups.map((d) => G.formatDisplayName(d)).join(', '))}</b>. Klik Simpan sekali lagi untuk tetap menambahkan.</div>`;
      return;
    }
    savePersonModal._dupWarned = false;

    const relType = document.getElementById('pf-relation-type').value || 'kandung';
    const custody = document.getElementById('pf-custody').value || 'keduanya';

    if (mode === 'add-parent' && targetId) {
      const tempPersons = state.snap.persons.concat([personRecord]);
      const v = G.validateParentChild(personRecord.id, targetId, relType, tempPersons, state.snap.parentChild, state.snap.unions);
      if (!v.ok) { alertBox.innerHTML = `<div class="alert alert-error">${escapeHtml(v.errors.join(' '))}</div>`; return; }
      if (v.warnings.length > 0 && !savePersonModal._dateWarned) {
        savePersonModal._dateWarned = true;
        alertBox.innerHTML = `<div class="alert alert-warn">${escapeHtml(v.warnings.join(' '))} Klik Simpan lagi jika ingin melanjutkan.</div>`;
        return;
      }
    }
    if (mode === 'add-child' && targetId) {
      const tempPersons = state.snap.persons.concat([personRecord]);
      const v = G.validateParentChild(targetId, personRecord.id, relType, tempPersons, state.snap.parentChild, state.snap.unions);
      if (!v.ok) { alertBox.innerHTML = `<div class="alert alert-error">${escapeHtml(v.errors.join(' '))}</div>`; return; }
      if (v.warnings.length > 0 && !savePersonModal._dateWarned) {
        savePersonModal._dateWarned = true;
        alertBox.innerHTML = `<div class="alert alert-warn">${escapeHtml(v.warnings.join(' '))} Klik Simpan lagi jika ingin melanjutkan.</div>`;
        return;
      }
    }
    savePersonModal._dateWarned = false;

    await db.mutate('persons', existingId ? 'UPDATE' : 'CREATE', personRecord, `${existingId ? 'Ubah' : 'Tambah'} anggota: ${G.formatDisplayName(personRecord)}`);

    if (state.snap.persons.length === 0) {
      await db.mutate('meta', 'UPSERT', { key: 'rootPersonId', value: personRecord.id }, 'Set Orang Awal (Gen 1)');
    }

    if (mode === 'add-parent' && targetId) {
      await db.mutate('parentChild', 'CREATE', { id: window.familyUuid('PC'), parentId: personRecord.id, childId: targetId, relationType: relType }, `Tambah orang tua (${relType}) -> ${G.formatDisplayName(personRecord)}`);
    } else if (mode === 'add-child' && targetId) {
      // Simpan relasi anak ke orang tua yang dipilih
      await db.mutate('parentChild', 'CREATE', { id: window.familyUuid('PC'), parentId: targetId, childId: personRecord.id, relationType: relType, custody }, `Tambah anak (${relType}) -> ${G.formatDisplayName(personRecord)}`);
      // Jika orang tua ini memiliki pasangan aktif (menikah), otomatis tautkan juga ke pasangannya agar anak milik bersama Ayah & Ibu!
      const activeUnion = state.snap.unions.find((u) => (u.partner1Id === targetId || u.partner2Id === targetId) && u.status === 'menikah');
      if (activeUnion) {
        const spouseId = activeUnion.partner1Id === targetId ? activeUnion.partner2Id : activeUnion.partner1Id;
        await db.mutate('parentChild', 'CREATE', { id: window.familyUuid('PC'), parentId: spouseId, childId: personRecord.id, relationType: relType, custody }, `Tautkan anak ke pasangan (milik bersama Ayah & Ibu)`);
      }
    } else if (mode === 'add-spouse' && targetId) {
      const uStatus = document.getElementById('pf-union-status').value || 'menikah';
      const uStart = document.getElementById('pf-union-start').value || '';
      const uEnd = uStatus === 'menikah' ? '' : (document.getElementById('pf-union-end').value || '');
      await db.mutate('unions', 'CREATE', { id: window.familyUuid('U'), partner1Id: targetId, partner2Id: personRecord.id, status: uStatus, startDate: uStart, endDate: uEnd, notes: '' }, `Tambah pasangan (${uStatus}) -> ${G.formatDisplayName(personRecord)}`);
    } else if (mode === 'add-sibling' && targetId) {
      const adj = G.buildAdjacency(state.snap.persons, state.snap.parentChild, state.snap.unions);
      const parents = adj.parentsOf.get(targetId) || [];
      if (parents.length === 0) {
        const placeholder = { id: window.familyUuid('P'), fullName: 'Belum diketahui', nickname: '', gender: 'X', isAlive: false, isUnknown: true };
        await db.mutate('persons', 'CREATE', placeholder, 'Placeholder orang tua untuk menghubungkan saudara');
        await db.mutate('parentChild', 'CREATE', { id: window.familyUuid('PC'), parentId: placeholder.id, childId: targetId, relationType: 'kandung' }, 'Hubungkan ke orang tua belum diketahui');
        await db.mutate('parentChild', 'CREATE', { id: window.familyUuid('PC'), parentId: placeholder.id, childId: personRecord.id, relationType: 'kandung' }, 'Hubungkan saudara ke orang tua belum diketahui');
      } else {
        for (const par of parents) {
          await db.mutate('parentChild', 'CREATE', { id: window.familyUuid('PC'), parentId: par.id, childId: personRecord.id, relationType: par.relationType || 'kandung' }, `Hubungkan saudara ke orang tua`);
        }
      }
    }

    closePersonModal();
    showToast(db.isOnline() ? 'Tersimpan & dijadwalkan sinkron!' : 'Tersimpan offline di perangkat!');
    setTimeout(fitTree, 150);
  }

  /* ================== UI EVENTS ================== */
  function switchTab(name) {
    document.querySelectorAll('.tab').forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === name));
    document.querySelectorAll('.view-panel').forEach((p) => p.classList.toggle('active', p.id === `view-${name}`));
    if (name === 'tree') setTimeout(fitTree, 60);
    if (name === 'history') renderHistory();
  }

  function applyLanguage() {
    document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => { el.placeholder = t(el.dataset.i18nPlaceholder); });
    document.getElementById('btn-lang-toggle').textContent = state.lang.toUpperCase();
    renderTree();
    renderList();
  }

  /* ================== UNION / PERCERAIAN & HAK ASUH MODAL ================== */
  function openUnionModal(unionId) {
    const u = state.snap.unions.find((x) => x.id === unionId);
    if (!u) return;
    const p1 = state.snap.persons.find((x) => x.id === u.partner1Id);
    const p2 = state.snap.persons.find((x) => x.id === u.partner2Id);
    document.getElementById('uf-id').value = u.id;
    document.getElementById('union-pair-label').innerHTML = `<b>${escapeHtml(G.formatDisplayName(p1))}</b> & <b>${escapeHtml(G.formatDisplayName(p2))}</b>`;
    document.getElementById('uf-status').value = u.status || 'menikah';
    document.getElementById('uf-startDate').value = /^\d{4}-\d{2}-\d{2}$/.test(u.startDate || '') ? u.startDate : '';
    document.getElementById('uf-endDate').value = /^\d{4}-\d{2}-\d{2}$/.test(u.endDate || '') ? u.endDate : '';
    document.getElementById('uf-notes').value = u.notes || '';
    document.getElementById('uf-end-wrap').style.display = (u.status === 'menikah') ? 'none' : 'block';

    // Cari anak bersama dari pasangan ini untuk pengaturan hak asuh saat Cerai
    const c1 = new Set(state.snap.parentChild.filter((e) => e.parentId === u.partner1Id).map((e) => e.childId));
    const sharedChildrenIds = state.snap.parentChild.filter((e) => e.parentId === u.partner2Id && c1.has(e.childId)).map((e) => e.childId);
    const uniqueChildren = Array.from(new Set(sharedChildrenIds)).map((cid) => state.snap.persons.find((p) => p.id === cid)).filter(Boolean);

    const sec = document.getElementById('uf-children-section');
    const listEl = document.getElementById('uf-children-list');
    sec.style.display = (u.status === 'cerai' && uniqueChildren.length > 0) ? 'block' : 'none';
    listEl.innerHTML = uniqueChildren.map((child) => {
      const edge = state.snap.parentChild.find((e) => e.childId === child.id && (e.parentId === u.partner1Id || e.parentId === u.partner2Id));
      const curCustody = (edge && edge.custody) ? edge.custody : 'keduanya';
      return `
        <div class="rel-list-item">
          <span style="font-weight:600;">${escapeHtml(G.formatDisplayName(child))}</span>
          <select class="btn btn-sm" data-custody-child="${child.id}">
            <option value="keduanya" ${curCustody === 'keduanya' ? 'selected' : ''}>Keduanya</option>
            <option value="ayah" ${curCustody === 'ayah' ? 'selected' : ''}>Ikut Ayah</option>
            <option value="ibu" ${curCustody === 'ibu' ? 'selected' : ''}>Ikut Ibu</option>
          </select>
        </div>`;
    }).join('');

    document.getElementById('union-modal').classList.add('open');
  }

  function closeUnionModal() {
    document.getElementById('union-modal').classList.remove('open');
  }

  async function saveUnionModal() {
    const uid = document.getElementById('uf-id').value;
    const u = state.snap.unions.find((x) => x.id === uid);
    if (!u) return;
    const status = document.getElementById('uf-status').value;
    const updated = Object.assign({}, u, {
      status,
      startDate: document.getElementById('uf-startDate').value || '',
      endDate: status === 'menikah' ? '' : (document.getElementById('uf-endDate').value || ''),
      notes: document.getElementById('uf-notes').value.trim()
    });
    await db.mutate('unions', 'UPDATE', updated, `Ubah status pernikahan menjadi ${status}`);

    // Simpan perubahan hak asuh anak bila bercerai
    const selects = document.querySelectorAll('[data-custody-child]');
    for (const sel of selects) {
      const childId = sel.getAttribute('data-custody-child');
      const val = status === 'cerai' ? sel.value : 'keduanya';
      const edges = state.snap.parentChild.filter((e) => e.childId === childId && (e.parentId === u.partner1Id || e.parentId === u.partner2Id));
      for (const e of edges) {
        if ((e.custody || 'keduanya') !== val) {
          await db.mutate('parentChild', 'UPDATE', Object.assign({}, e, { custody: val }), `Ubah status anak: ${val === 'ayah' ? 'Ikut Ayah' : val === 'ibu' ? 'Ikut Ibu' : 'Keduanya'}`);
        }
      }
    }

    closeUnionModal();
    showToast('Status pernikahan & hak asuh anak diperbarui!');
  }

  function wireEvents() {
    // Auth events
    document.querySelectorAll('[data-auth-tab]').forEach((btn) => { btn.onclick = () => setAuthMode(btn.dataset.authTab); });
    document.getElementById('auth-form').onsubmit = handleAuthSubmit;
    document.getElementById('btn-auth-guest').onclick = async () => {
      state.currentUser = { id: 'GUEST', name: 'Mode Lokal', email: 'lokal@keluarga', role: 'Pemilik' };
      await db.setMeta('currentUser', state.currentUser);
      await db.setMeta('sessionActive', true);
      updateUserUI();
      closeAuthOverlay();
      await postLoginFlow();
    };
    document.getElementById('btn-logout').onclick = async () => {
      await db.setMeta('sessionActive', false);
      state.currentUser = null;
      openAuthOverlay();
    };
    document.getElementById('btn-open-auth-settings').onclick = () => openAuthOverlay();

    // Tabs
    document.querySelectorAll('.tab').forEach((btn) => { btn.onclick = () => switchTab(btn.dataset.tab); });

    // Search
    document.getElementById('search-input').addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      renderTree();
      renderList();
    });

    // Font scale
    document.getElementById('font-scale-select').onchange = async (e) => {
      document.body.classList.remove('font-large', 'font-xlarge');
      if (e.target.value === 'large') document.body.classList.add('font-large');
      if (e.target.value === 'xlarge') document.body.classList.add('font-xlarge');
      await db.setMeta('fontScale', e.target.value);
    };

    // Language
    document.getElementById('btn-lang-toggle').onclick = () => {
      state.lang = state.lang === 'id' ? 'en' : 'id';
      applyLanguage();
    };

    // Simulated offline
    const simBtn = document.getElementById('btn-sim-offline');
    simBtn.onclick = () => {
      const next = !db.simulatedOffline;
      db.setSimulatedOffline(next);
      simBtn.textContent = next ? 'Kembali Online' : 'Simulasi Offline';
      simBtn.classList.toggle('btn-accent', next);
      showToast(next ? 'Mode simulasi OFFLINE aktif.' : 'Kembali ONLINE — memeriksa antrean sinkronisasi...');
    };

    // Sync
    document.getElementById('sync-pill').onclick = () => switchTab('history');
    document.getElementById('btn-sync-now').onclick = async () => {
      const res = await db.syncNow(true);
      if (res.ok) showToast(`Sinkron berhasil! (${res.pushed || 0} perubahan terkirim)`);
      else if (res.reason === 'no-url') showToast('Isi URL Google Apps Script di tab Pengaturan terlebih dahulu.');
      else if (res.reason === 'offline') showToast('Sedang offline.');
      else showToast('Gagal sinkron: ' + (res.error || 'cek URL/koneksi'));
      renderHistory();
    };

    // OCR KTP in Lineage Tab
    document.getElementById('btn-toggle-paste-ktp').onclick = () => {
      const p = document.getElementById('paste-ktp-panel');
      p.style.display = p.style.display === 'none' ? 'block' : 'none';
    };
    document.getElementById('btn-parse-pasted-ktp').onclick = () => {
      const txt = document.getElementById('paste-ktp-text').value;
      if (!txt.trim()) { showToast('Tempel teks KTP terlebih dahulu.'); return; }
      const parsed = OCR.parseKtpText(txt);
      applyOcrResultToLineage(parsed);
      showToast('Data KTP berhasil diekstrak!');
    };
    document.getElementById('lineage-ktp-input').onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const preview = document.getElementById('lineage-ktp-preview');
      const status = document.getElementById('lineage-ocr-status');
      preview.src = URL.createObjectURL(file);
      preview.style.display = 'block';
      status.textContent = 'Memuat modul OCR KTP...';
      try {
        const parsed = await OCR.scanKtpImage(file, (p) => {
          status.textContent = `Membaca KTP: ${p.status}${p.progress != null ? ' (' + p.progress + '%)' : ''}`;
        });
        status.textContent = 'Selesai membaca KTP!';
        applyOcrResultToLineage(parsed);
      } catch (err) {
        status.textContent = 'OCR otomatis gagal: ' + err.message;
        document.getElementById('paste-ktp-panel').style.display = 'block';
      }
      e.target.value = '';
    };
    document.getElementById('btn-check-lineage').onclick = runLineageCheck;
    document.getElementById('btn-add-from-ocr').onclick = () => {
      openPersonModal('add-root', null, state.lastOcrResult);
    };

    // OCR KTP inside Add/Edit Modal
    document.getElementById('modal-ktp-input').onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const status = document.getElementById('modal-ocr-status');
      status.textContent = 'Memindai KTP...';
      try {
        const parsed = await OCR.scanKtpImage(file, (p) => {
          status.textContent = `Memindai KTP: ${p.status}${p.progress != null ? ' (' + p.progress + '%)' : ''}`;
        });
        if (parsed.fullName) document.getElementById('pf-fullName').value = parsed.fullName;
        if (parsed.gender) document.getElementById('pf-gender').value = parsed.gender;
        if (parsed.birthDate) document.getElementById('pf-birthDate').value = parsed.birthDate;
        if (parsed.birthPlace) document.getElementById('pf-birthPlace').value = parsed.birthPlace;
        status.textContent = `Terisi otomatis! ${parsed.nikMasked ? '(NIK ' + parsed.nikMasked + ' tidak disimpan)' : ''}`;
      } catch (err) {
        status.textContent = 'Gagal memindai: ' + err.message;
      }
      e.target.value = '';
    };

    // Tree interactions
    document.getElementById('tree-nodes').addEventListener('click', (e) => {
      const addParentBtn = e.target.closest('[data-add-parent]');
      if (addParentBtn) { e.stopPropagation(); openPersonModal('add-parent', addParentBtn.getAttribute('data-add-parent')); return; }
      const collapseBtn = e.target.closest('[data-collapse]');
      if (collapseBtn) {
        e.stopPropagation();
        const id = collapseBtn.getAttribute('data-collapse');
        if (state.collapsedIds.has(id)) state.collapsedIds.delete(id);
        else state.collapsedIds.add(id);
        renderTree();
        return;
      }
      const card = e.target.closest('.person-card');
      if (card) openDrawer(card.getAttribute('data-id'));
    });

    // Pan & Zoom
    const viewTree = document.getElementById('view-tree');
    viewTree.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.person-card') || e.target.closest('.drawer') || e.target.closest('.canvas-controls')) return;
      state.dragging = true;
      state.dragStartX = e.clientX;
      state.dragStartY = e.clientY;
      state.panStartX = state.panX;
      state.panStartY = state.panY;
      viewTree.classList.add('dragging');
      viewTree.setPointerCapture(e.pointerId);
    });
    viewTree.addEventListener('pointermove', (e) => {
      if (!state.dragging) return;
      state.panX = state.panStartX + (e.clientX - state.dragStartX);
      state.panY = state.panStartY + (e.clientY - state.dragStartY);
      applyTransform();
    });
    const endDrag = () => { state.dragging = false; viewTree.classList.remove('dragging'); };
    viewTree.addEventListener('pointerup', endDrag);
    viewTree.addEventListener('pointercancel', endDrag);
    viewTree.addEventListener('wheel', (e) => {
      if (e.target.closest('.drawer')) return;
      e.preventDefault();
      state.zoom = Math.max(0.3, Math.min(2.0, state.zoom * (e.deltaY < 0 ? 1.09 : 0.92)));
      applyTransform();
    }, { passive: false });

    document.getElementById('btn-zoom-in').onclick = () => { state.zoom = Math.min(2, state.zoom * 1.15); applyTransform(); };
    document.getElementById('btn-zoom-out').onclick = () => { state.zoom = Math.max(0.3, state.zoom / 1.15); applyTransform(); };
    document.getElementById('btn-zoom-fit').onclick = fitTree;
    document.getElementById('btn-print-tree').onclick = () => window.print();
    document.getElementById('btn-print-settings').onclick = () => { switchTab('tree'); setTimeout(() => window.print(), 250); };

    // Modal & Drawer
    document.getElementById('btn-add-root-or-person').onclick = () => openPersonModal('add-root');
    document.getElementById('btn-add-from-list').onclick = () => openPersonModal('add-root');
    document.getElementById('btn-close-drawer').onclick = closeDrawer;
    document.getElementById('btn-close-person-modal').onclick = closePersonModal;
    document.getElementById('btn-cancel-person-modal').onclick = closePersonModal;
    document.getElementById('pf-union-status').onchange = (e) => {
      document.getElementById('pf-union-end-wrap').style.display = e.target.value === 'menikah' ? 'none' : 'block';
    };
    document.getElementById('btn-close-union-modal').onclick = closeUnionModal;
    document.getElementById('btn-cancel-union-modal').onclick = closeUnionModal;
    document.getElementById('btn-save-union').onclick = saveUnionModal;
    document.getElementById('uf-status').onchange = (e) => {
      document.getElementById('uf-end-wrap').style.display = e.target.value === 'menikah' ? 'none' : 'block';
      document.getElementById('uf-children-section').style.display = (e.target.value === 'cerai' && document.getElementById('uf-children-list').children.length > 0) ? 'block' : 'none';
    };
    document.getElementById('btn-save-person').onclick = savePersonModal;
    document.getElementById('pf-isAlive').onchange = (e) => { document.getElementById('pf-death-fields').style.display = e.target.checked ? 'none' : 'grid'; };
    document.getElementById('pf-unknown').onchange = (e) => {
      document.getElementById('pf-fullName').disabled = e.target.checked;
      if (e.target.checked) document.getElementById('pf-fullName').value = '';
    };

    // Welcome
    document.getElementById('btn-welcome-demo').onclick = async () => {
      document.getElementById('welcome-modal').classList.remove('open');
      await db.loadDemoData();
      setTimeout(fitTree, 100);
      showToast('Contoh keluarga 3 generasi dimuat!');
    };
    document.getElementById('btn-welcome-fresh').onclick = () => {
      document.getElementById('welcome-modal').classList.remove('open');
      openPersonModal('add-root');
    };

    // Relationship Checker
    document.getElementById('btn-check-rel').onclick = () => {
      const a = document.getElementById('rel-person-a').value;
      const b = document.getElementById('rel-person-b').value;
      const res = G.findRelationship(a, b, state.snap.persons, state.snap.parentChild, state.snap.unions, state.lang);
      const box = document.getElementById('rel-result');
      if (!res.found) { box.innerHTML = `<div class="alert alert-warn">${escapeHtml(res.label)}</div>`; return; }
      const stepLabels = { UP: '↑ orang tua', DOWN: '↓ anak', SPOUSE: '♡ pasangan' };
      const chainHtml = res.path.map((node, i) => `${i > 0 ? `<span class="path-arrow">${stepLabels[node.step] || '→'}</span>` : ''}<span class="path-node">${escapeHtml(node.name)}</span>`).join('');
      box.innerHTML = `<div class="alert alert-ok"><div style="font-size:1.15rem;font-weight:800;">${escapeHtml(res.label)}</div><div class="path-chain">${chainHtml}</div></div>`;
    };

    // Settings
    document.getElementById('btn-save-settings').onclick = async () => {
      const treeName = document.getElementById('setting-tree-name').value.trim() || 'Pohon Keluarga';
      const gasUrl = document.getElementById('setting-gas-url').value.trim();
      await db.setMeta('gasUrl', gasUrl);
      await db.mutate('meta', 'UPSERT', { key: 'treeName', value: treeName }, `Ubah nama pohon: ${treeName}`);
      showToast('Pengaturan disimpan!');
      updateSyncIndicators();
    };
    document.getElementById('btn-test-gas').onclick = async () => {
      const gasUrl = document.getElementById('setting-gas-url').value.trim();
      const box = document.getElementById('gas-test-result');
      if (!gasUrl) { box.innerHTML = '<div class="alert alert-error">Masukkan URL Web App Google Apps Script terlebih dahulu.</div>'; return; }
      box.innerHTML = '<div class="alert alert-info">Menguji koneksi ke Google Apps Script...</div>';
      try {
        const res = await db.callGas(gasUrl, { action: 'ping' });
        if (res && res.ok) box.innerHTML = `<div class="alert alert-ok">Terhubung! Skema v${escapeHtml(res.schemaVersion || '1.0.0')} · Waktu server: ${escapeHtml(res.serverTime)}</div>`;
        else throw new Error((res && res.error) || 'Respons tidak sesuai');
      } catch (err) {
        box.innerHTML = `<div class="alert alert-error">Gagal terhubung: ${escapeHtml(err.message)}.</div>`;
      }
    };
    document.getElementById('btn-push-all').onclick = async () => {
      try { await db.uploadFullSnapshotToGas(); showToast('Seluruh data lokal berhasil diunggah ke Spreadsheet!'); renderHistory(); }
      catch (err) { showToast('Gagal mengunggah: ' + err.message); }
    };

    // Export / Import
    document.getElementById('btn-export-gedcom').onclick = () => { E.exportGedcom(state.snap); showToast('File GEDCOM (.ged) diunduh!'); };
    document.getElementById('btn-export-json').onclick = () => { E.exportJson(state.snap); showToast('Cadangan JSON diunduh!'); };
    document.getElementById('input-import-json').onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const data = JSON.parse(await file.text());
        if (!Array.isArray(data.persons)) throw new Error('Format JSON tidak valid.');
        await db.clearAllData();
        for (const p of data.persons) await db.putOne('persons', p);
        for (const pc of (data.parentChild || [])) await db.putOne('parentChild', pc);
        for (const u of (data.unions || [])) await db.putOne('unions', u);
        if (data.rootPersonId) await db.setMeta('rootPersonId', data.rootPersonId);
        if (data.treeName) await db.setMeta('treeName', data.treeName);
        await refresh();
        fitTree();
        showToast(`Berhasil mengimpor ${data.persons.length} anggota!`);
      } catch (err) { showToast('Gagal impor: ' + err.message); }
      e.target.value = '';
    };
    document.getElementById('btn-load-demo').onclick = async () => {
      if (!confirm('Muat ulang contoh keluarga 3 generasi?')) return;
      await db.loadDemoData();
      setTimeout(fitTree, 100);
      switchTab('tree');
      showToast('Contoh keluarga 3 generasi dimuat!');
    };
    document.getElementById('btn-clear-local').onclick = async () => {
      if (!confirm('Kosongkan seluruh data lokal di browser ini?')) return;
      await db.clearAllData();
      closeDrawer();
      showToast('Data lokal dikosongkan.');
    };
  }

  async function init() {
    await db.init();
    db.onChange = () => refresh();
    db.onSyncStatus = ({ state: st, detail }) => {
      updateSyncIndicators(st, detail);
      if (st === 'online-reconnected') showToast('Internet kembali! Menyinkronkan perubahan lokal secara otomatis...');
      if (st === 'synced' && detail && detail.pushed > 0) showToast(`Sinkron otomatis selesai (${detail.pushed} perubahan terkirim).`);
    };

    document.getElementById('setting-gas-url').value = await db.getGasUrl();
    document.getElementById('setting-tree-name').value = await db.getMeta('treeName', 'Pohon Keluarga');
    const fontScale = await db.getMeta('fontScale', 'normal');
    document.getElementById('font-scale-select').value = fontScale;
    if (fontScale === 'large') document.body.classList.add('font-large');
    if (fontScale === 'xlarge') document.body.classList.add('font-xlarge');

    wireEvents();

    const sessionActive = await db.getMeta('sessionActive', false);
    const savedUser = await db.getMeta('currentUser', null);
    if (sessionActive && savedUser) {
      state.currentUser = savedUser;
      await postLoginFlow();
    } else {
      await refresh();
      openAuthOverlay();
    }

    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  init();
})();
