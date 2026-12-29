/**
 * graph.js — Logika Silsilah, Validasi PRD, Perhitungan Generasi,
 * Cek Hubungan & Cek Otomatis Urutan Silsilah (v2: Nama + Tanggal Lahir)
 */
(function (global) {
  'use strict';

  const GEN_LABELS_ID = {
    1: 'Orang Awal',
    2: 'Orang Tua',
    3: 'Kakek & Nenek',
    4: 'Buyut',
    5: 'Canggah',
    6: 'Wareng',
    7: 'Udeg-udeg',
    8: 'Gantung Siwur'
  };

  const GEN_LABELS_EN = {
    1: 'Starting Person',
    2: 'Parents',
    3: 'Grandparents',
    4: 'Great-Grandparents',
    5: '2x Great-Grandparents',
    6: '3x Great-Grandparents'
  };

  function getGenerationLabel(genNumber, lang = 'id') {
    if (genNumber <= 0) {
      if (genNumber === 0) return lang === 'en' ? 'Children' : 'Anak';
      if (genNumber === -1) return lang === 'en' ? 'Grandchildren' : 'Cucu';
      return lang === 'en' ? `Descendant (${Math.abs(genNumber - 1)})` : `Cicit/Keturunan (${Math.abs(genNumber - 1)})`;
    }
    const dict = lang === 'en' ? GEN_LABELS_EN : GEN_LABELS_ID;
    return dict[genNumber] || (lang === 'en' ? `Ancestor Gen ${genNumber}` : `Leluhur Gen ${genNumber}`);
  }

  function extractYear(dateStr) {
    if (!dateStr) return null;
    const m = String(dateStr).match(/(\d{4})/);
    return m ? parseInt(m[1], 10) : null;
  }

  function normalizeDateIso(dateStr) {
    if (!dateStr) return '';
    const s = String(dateStr).trim();
    const iso = s.match(/^(\d{4})[\-\/\.](\d{1,2})[\-\/\.](\d{1,2})$/);
    if (iso) return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
    const dmy = s.match(/^(\d{1,2})[\-\/\.](\d{1,2})[\-\/\.](\d{4})$/);
    if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
    return s;
  }

  function normalizeName(str) {
    return String(str || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function formatDisplayName(p) {
    if (!p) return 'Belum diketahui';
    if (p.isUnknown || !p.fullName) return 'Belum diketahui';
    const parts = [];
    if (p.title) parts.push(p.title);
    parts.push(p.fullName);
    if (p.clan) parts.push(p.clan);
    return parts.join(' ').trim();
  }

  function formatYears(p) {
    if (!p || p.isUnknown) return '—';
    const b = p.birthDate ? String(p.birthDate).trim() : '';
    const d = !p.isAlive ? (p.deathDate ? String(p.deathDate).trim() : 'wafat') : '';
    const by = b ? (b.startsWith('~') ? b : (extractYear(b) || b)) : '?';
    if (!p.isAlive) {
      const dy = d === 'wafat' ? '?' : (d.startsWith('~') ? d : (extractYear(d) || d));
      return `${by} – ${dy}`;
    }
    return b ? `Lahir ${by}` : 'Masih hidup';
  }

  function buildAdjacency(persons, parentChild, unions) {
    const byId = new Map();
    persons.forEach((p) => byId.set(p.id, p));

    const parentsOf = new Map();
    const childrenOf = new Map();
    const spousesOf = new Map();

    persons.forEach((p) => {
      parentsOf.set(p.id, []);
      childrenOf.set(p.id, []);
      spousesOf.set(p.id, []);
    });

    parentChild.forEach((e) => {
      if (!byId.has(e.parentId) || !byId.has(e.childId)) return;
      parentsOf.get(e.childId).push({ id: e.parentId, relationType: e.relationType || 'kandung', custody: e.custody || 'keduanya', edgeId: e.id });
      childrenOf.get(e.parentId).push({ id: e.childId, relationType: e.relationType || 'kandung', custody: e.custody || 'keduanya', edgeId: e.id });
    });

    unions.forEach((u) => {
      if (!byId.has(u.partner1Id) || !byId.has(u.partner2Id)) return;
      spousesOf.get(u.partner1Id).push({ id: u.partner2Id, union: u });
      spousesOf.get(u.partner2Id).push({ id: u.partner1Id, union: u });
    });

    return { byId, parentsOf, childrenOf, spousesOf };
  }

  function validateParentChild(parentId, childId, relationType, persons, parentChild, unions) {
    const errors = [];
    const warnings = [];
    if (parentId === childId) {
      errors.push('Seseorang tidak dapat menjadi orang tua bagi dirinya sendiri.');
      return { ok: false, errors, warnings };
    }

    const adj = buildAdjacency(persons, parentChild, unions);
    const parent = adj.byId.get(parentId);
    const child = adj.byId.get(childId);
    if (!parent || !child) {
      errors.push('Anggota tidak ditemukan.');
      return { ok: false, errors, warnings };
    }

    const exists = parentChild.some((e) => e.parentId === parentId && e.childId === childId);
    if (exists) {
      errors.push('Hubungan orang tua–anak ini sudah tercatat.');
      return { ok: false, errors, warnings };
    }

    const visited = new Set();
    const stack = [parentId];
    while (stack.length > 0) {
      const cur = stack.pop();
      if (visited.has(cur)) continue;
      visited.add(cur);
      for (const p of (adj.parentsOf.get(cur) || [])) {
        if (p.id === childId) {
          errors.push('Tidak valid: seseorang tidak boleh menjadi leluhur bagi dirinya sendiri.');
          return { ok: false, errors, warnings };
        }
        stack.push(p.id);
      }
    }

    if (relationType === 'kandung' && (parent.gender === 'L' || parent.gender === 'P')) {
      const currentBioSameGender = (adj.parentsOf.get(childId) || []).find((p) => {
        const obj = adj.byId.get(p.id);
        return p.relationType === 'kandung' && obj && obj.gender === parent.gender;
      });
      if (currentBioSameGender) {
        const label = parent.gender === 'L' ? 'ayah kandung' : 'ibu kandung';
        errors.push(`Anak sudah memiliki ${label}. Gunakan jenis relasi angkat, tiri, atau asuh.`);
        return { ok: false, errors, warnings };
      }
    }

    const py = extractYear(parent.birthDate);
    const cy = extractYear(child.birthDate);
    if (py && cy && cy <= py) {
      warnings.push(`Periksa tanggal lahir: anak (${cy}) lahir sebelum atau sama dengan orang tua (${py}).`);
    } else if (py && cy && (cy - py) < 12) {
      warnings.push(`Selisih usia orang tua dan anak kurang dari 12 tahun (${cy - py} thn).`);
    }

    return { ok: true, errors, warnings };
  }

  function findPossibleDuplicates(candidate, persons, excludeId = null) {
    const name = normalizeName(candidate.fullName);
    if (!name || name === 'belum diketahui' || name.length < 3) return [];
    return persons.filter((p) => {
      if (p.id === excludeId || p.isUnknown) return false;
      const other = normalizeName(p.fullName);
      if (!other) return false;
      return other === name || other.includes(name) || name.includes(other);
    });
  }

  function computeGenerations(anchorId, persons, parentChild, unions) {
    const adj = buildAdjacency(persons, parentChild, unions);
    const gen = new Map();
    if (persons.length === 0) return gen;

    const startId = (anchorId && adj.byId.has(anchorId)) ? anchorId : persons[0].id;
    gen.set(startId, 1);
    const queue = [startId];

    while (queue.length > 0) {
      const cur = queue.shift();
      const g = gen.get(cur);
      for (const p of (adj.parentsOf.get(cur) || [])) {
        if (!gen.has(p.id)) { gen.set(p.id, g + 1); queue.push(p.id); }
      }
      for (const c of (adj.childrenOf.get(cur) || [])) {
        if (!gen.has(c.id)) { gen.set(c.id, g - 1); queue.push(c.id); }
      }
      for (const s of (adj.spousesOf.get(cur) || [])) {
        if (!gen.has(s.id)) { gen.set(s.id, g); queue.push(s.id); }
      }
    }
    persons.forEach((p) => { if (!gen.has(p.id)) gen.set(p.id, 1); });
    return gen;
  }

  /**
   * Cek Otomatis Urutan Silsilah (v2):
   * Mencari anggota berdasarkan Nama Lengkap (dan opsional Tanggal/Tahun Lahir dari input atau OCR KTP),
   * mengurutkan skor kecocokan tertinggi di atas.
   */
  function findLineageMatches(queryName, queryBirthDate, persons) {
    const qName = normalizeName(queryName);
    const qDob = normalizeDateIso(queryBirthDate);
    const qYear = extractYear(qDob);
    if (!qName && !qDob) return [];

    const results = [];
    persons.forEach((p) => {
      if (p.isUnknown) return;
      const pName = normalizeName(p.fullName);
      const pNick = normalizeName(p.nickname);
      const pDisplay = normalizeName(formatDisplayName(p));
      const pDob = normalizeDateIso(p.birthDate);
      const pYear = extractYear(pDob);

      let score = 0;
      let matchLabel = '';

      if (qName) {
        if (pName === qName || pDisplay === qName) {
          score += 70;
          matchLabel = 'Nama tepat';
        } else if (pName.includes(qName) || qName.includes(pName) || (pNick && pNick === qName)) {
          score += 45;
          matchLabel = 'Nama cocok sebagian';
        } else {
          // Kecocokan per token kata
          const qTokens = qName.split(' ').filter((w) => w.length >= 2);
          const pTokens = new Set((pName + ' ' + pNick).split(' '));
          const hits = qTokens.filter((w) => pTokens.has(w)).length;
          if (hits > 0 && qTokens.length > 0) {
            score += Math.round((hits / qTokens.length) * 35);
            matchLabel = 'Kemiripan kata nama';
          }
        }
      }

      if (qDob) {
        if (pDob && pDob === qDob) {
          score += 50;
          matchLabel = score >= 110 ? 'Cocok Tepat: Nama & Tanggal Lahir' : 'Tanggal lahir tepat';
        } else if (qYear && pYear && qYear === pYear) {
          score += 25;
          matchLabel = matchLabel ? `${matchLabel} · Tahun lahir cocok` : 'Tahun lahir cocok';
        } else if (pDob && pDob !== qDob && score > 0) {
          score -= 10;
        }
      }

      if (score >= 25) {
        results.push({ person: p, score: Math.min(100, score), matchLabel });
      }
    });

    return results.sort((a, b) => b.score - a.score);
  }

  /**
   * Membangun urutan silsilah lengkap untuk satu anggota:
   * - ancestorLevels: array tingkat leluhur ke atas (Orang Tua, Kakek/Nenek, Buyut, Canggah, dst.)
   * - descendantLevels: array tingkat keturunan ke bawah (Anak, Cucu, Cicit, dst.)
   * - siblings: saudara kandung/seayah/seibu
   * - spouses: pasangan
   */
  function buildFullLineage(personId, persons, parentChild, unions, lang = 'id') {
    const adj = buildAdjacency(persons, parentChild, unions);
    const root = adj.byId.get(personId);
    if (!root) return null;

    // Leluhur ke atas (BFS per level, anti-siklus)
    const ancestorLevels = [];
    const seenUp = new Set([personId]);
    let currentUp = [personId];
    let levelUp = 1;
    while (currentUp.length > 0 && levelUp <= 12) {
      const next = [];
      const levelPeople = [];
      currentUp.forEach((cid) => {
        (adj.parentsOf.get(cid) || []).forEach((pe) => {
          if (!seenUp.has(pe.id) && adj.byId.has(pe.id)) {
            seenUp.add(pe.id);
            next.push(pe.id);
            levelPeople.push({
              person: adj.byId.get(pe.id),
              relationType: pe.relationType || 'kandung',
              via: formatDisplayName(adj.byId.get(cid))
            });
          }
        });
      });
      if (levelPeople.length > 0) {
        ancestorLevels.push({
          level: levelUp,
          label: getGenerationLabel(levelUp + 1, lang),
          members: levelPeople
        });
      }
      currentUp = next;
      levelUp++;
    }

    // Keturunan ke bawah (BFS per level, anti-siklus)
    const descendantLevels = [];
    const seenDown = new Set([personId]);
    let currentDown = [personId];
    let levelDown = 1;
    while (currentDown.length > 0 && levelDown <= 10) {
      const next = [];
      const levelPeople = [];
      currentDown.forEach((pid) => {
        (adj.childrenOf.get(pid) || []).forEach((ce) => {
          if (!seenDown.has(ce.id) && adj.byId.has(ce.id)) {
            seenDown.add(ce.id);
            next.push(ce.id);
            levelPeople.push({
              person: adj.byId.get(ce.id),
              relationType: ce.relationType || 'kandung',
              via: formatDisplayName(adj.byId.get(pid))
            });
          }
        });
      });
      if (levelPeople.length > 0) {
        descendantLevels.push({
          level: levelDown,
          label: getGenerationLabel(1 - levelDown, lang),
          members: levelPeople
        });
      }
      currentDown = next;
      levelDown++;
    }

    // Saudara (berbagi minimal 1 orang tua)
    const siblingIds = new Set();
    (adj.parentsOf.get(personId) || []).forEach((pe) => {
      (adj.childrenOf.get(pe.id) || []).forEach((ce) => {
        if (ce.id !== personId) siblingIds.add(ce.id);
      });
    });
    const siblings = Array.from(siblingIds).map((id) => adj.byId.get(id)).filter(Boolean);

    // Pasangan
    const spouses = (adj.spousesOf.get(personId) || []).map((s) => ({
      person: adj.byId.get(s.id),
      status: s.union.status || 'menikah'
    })).filter((s) => s.person);

    return { person: root, ancestorLevels, descendantLevels, siblings, spouses };
  }

  function computeTreeLayout(anchorId, persons, parentChild, unions, collapsedIds = new Set(), options = {}) {
    const cardW = options.cardW || 210;
    const cardH = options.cardH || 106;
    const gapX = options.gapX || 36;
    const gapY = options.gapY || 82;

    const adj = buildAdjacency(persons, parentChild, unions);
    const gens = computeGenerations(anchorId, persons, parentChild, unions);

    const hidden = new Set();
    collapsedIds.forEach((cid) => {
      if (!adj.byId.has(cid)) return;
      const stack = (adj.parentsOf.get(cid) || []).map((x) => x.id);
      const seen = new Set();
      while (stack.length > 0) {
        const pid = stack.pop();
        if (seen.has(pid)) continue;
        seen.add(pid);
        if (pid !== anchorId) {
          hidden.add(pid);
          (adj.parentsOf.get(pid) || []).forEach((gp) => stack.push(gp.id));
        }
      }
    });

    const visiblePersons = persons.filter((p) => !hidden.has(p.id));
    if (visiblePersons.length === 0) {
      return { nodes: [], edges: [], unionLines: [], genBands: [], width: 800, height: 400 };
    }

    const rows = new Map();
    visiblePersons.forEach((p) => {
      const g = gens.get(p.id) || 1;
      if (!rows.has(g)) rows.set(g, []);
      rows.get(g).push(p);
    });

    const sortedGens = Array.from(rows.keys()).sort((a, b) => b - a);
    const pos = new Map();
    const orderMap = new Map();

    sortedGens.forEach((g) => {
      const list = rows.get(g);
      const placed = new Set();
      const ordered = [];

      list.sort((a, b) => {
        const pa = (adj.parentsOf.get(a.id) || []).map((x) => pos.get(x.id)?.cx).filter((v) => v != null);
        const pb = (adj.parentsOf.get(b.id) || []).map((x) => pos.get(x.id)?.cx).filter((v) => v != null);
        const ma = pa.length ? pa.reduce((s, v) => s + v, 0) / pa.length : Number.MAX_SAFE_INTEGER;
        const mb = pb.length ? pb.reduce((s, v) => s + v, 0) / pb.length : Number.MAX_SAFE_INTEGER;
        if (ma !== mb) return ma - mb;
        if (a.id === anchorId) return -1;
        if (b.id === anchorId) return 1;
        return (a.birthDate || '').localeCompare(b.birthDate || '') || a.id.localeCompare(b.id);
      });

      list.forEach((p) => {
        if (placed.has(p.id)) return;
        placed.add(p.id);
        ordered.push(p);
        (adj.spousesOf.get(p.id) || []).forEach((sp) => {
          const spObj = adj.byId.get(sp.id);
          if (spObj && !placed.has(sp.id) && (gens.get(sp.id) === g) && !hidden.has(sp.id)) {
            placed.add(sp.id);
            ordered.push(spObj);
          }
        });
      });

      orderMap.set(g, ordered);
    });

    let maxRowCount = 0;
    sortedGens.forEach((g) => { maxRowCount = Math.max(maxRowCount, orderMap.get(g).length); });

    const totalPadX = 120;
    const totalPadY = 70;
    const canvasContentW = Math.max(maxRowCount * (cardW + gapX) - gapX, 600);
    const width = canvasContentW + totalPadX * 2;
    const height = sortedGens.length * (cardH + gapY) - gapY + totalPadY * 2;

    const genBands = [];
    const nodes = [];

    sortedGens.forEach((g, rowIndex) => {
      const list = orderMap.get(g);
      const rowW = list.length * (cardW + gapX) - gapX;
      const startX = totalPadX + (canvasContentW - rowW) / 2;
      const y = totalPadY + rowIndex * (cardH + gapY);

      genBands.push({ gen: g, y, height: cardH });

      list.forEach((p, idx) => {
        const x = startX + idx * (cardW + gapX);
        const cx = x + cardW / 2;
        const cy = y + cardH / 2;
        pos.set(p.id, { x, y, cx, cy });
        nodes.push({
          person: p,
          gen: g,
          x,
          y,
          w: cardW,
          h: cardH,
          hasParents: (adj.parentsOf.get(p.id) || []).length > 0,
          parentCount: (adj.parentsOf.get(p.id) || []).length,
          hasHiddenParents: (adj.parentsOf.get(p.id) || []).some((pe) => hidden.has(pe.id)),
          isCollapsed: collapsedIds.has(p.id)
        });
      });
    });

    const unionByPair = new Map();
    const unionLines = [];
    const seenPairs = new Set();
    unions.forEach((u) => {
      const key = [u.partner1Id, u.partner2Id].sort().join('|');
      if (seenPairs.has(key)) return;
      seenPairs.add(key);
      unionByPair.set(key, u);
      const p1 = pos.get(u.partner1Id);
      const p2 = pos.get(u.partner2Id);
      if (!p1 || !p2) return;
      unionLines.push({ id: u.id, partner1Id: u.partner1Id, partner2Id: u.partner2Id, p1, p2, status: u.status || 'menikah', startDate: u.startDate || '', endDate: u.endDate || '' });
    });

    // Kelompokkan anak berdasarkan pasangan orang tua (milik bersama Ayah & Ibu)
    const edges = [];
    const childParentMap = new Map();
    parentChild.forEach((e) => {
      if (!pos.has(e.parentId) || !pos.has(e.childId)) return;
      if (!childParentMap.has(e.childId)) childParentMap.set(e.childId, []);
      childParentMap.get(e.childId).push(e);
    });

    childParentMap.forEach((pEdges, childId) => {
      const cp = pos.get(childId);
      if (!cp) return;
      if (pEdges.length >= 2) {
        // Cari dua orang tua yang memiliki union (atau 2 orang tua pertama)
        let pairUnion = null;
        let eA = pEdges[0];
        let eB = pEdges[1];
        for (let i = 0; i < pEdges.length; i++) {
          for (let j = i + 1; j < pEdges.length; j++) {
            const k = [pEdges[i].parentId, pEdges[j].parentId].sort().join('|');
            if (unionByPair.has(k)) {
              pairUnion = unionByPair.get(k);
              eA = pEdges[i];
              eB = pEdges[j];
              break;
            }
          }
          if (pairUnion) break;
        }
        const pA = pos.get(eA.parentId);
        const pB = pos.get(eB.parentId);
        const objA = adj.byId.get(eA.parentId);
        const objB = adj.byId.get(eB.parentId);
        const relType = (eA.relationType === 'kandung' && eB.relationType === 'kandung') ? 'kandung' : (eA.relationType || eB.relationType);

        // Status hak asuh jika bercerai
        const isDivorced = pairUnion && pairUnion.status === 'cerai';
        const custodyVal = eA.custody && eA.custody !== 'keduanya'
          ? eA.custody
          : (eB.custody && eB.custody !== 'keduanya' ? eB.custody : 'keduanya');

        let originX = (pA.cx + pB.cx) / 2;
        let originY = (pA.cy + pB.cy) / 2; // tepat di garis tengah penghubung Ayah & Ibu
        let custodyLabel = '';
        let style = isDivorced ? 'divorced-shared' : 'married-center';

        if (isDivorced && (custodyVal === 'ayah' || custodyVal === 'ibu')) {
          const targetGender = custodyVal === 'ayah' ? 'L' : 'P';
          const chosenPos = (objA && objA.gender === targetGender) ? pA : ((objB && objB.gender === targetGender) ? pB : null);
          if (chosenPos) {
            originX = chosenPos.cx;
            originY = chosenPos.cy + 53;
            custodyLabel = custodyVal === 'ayah' ? 'Ikut Ayah' : 'Ikut Ibu';
            style = 'divorced-custody';
          }
        }

        edges.push({
          id: `JOINT_${childId}`,
          from: { cx: originX, cy: originY },
          to: { cx: cp.cx, cy: cp.cy - 53 },
          relationType: relType,
          style,
          custodyLabel,
          isCenter: style === 'married-center' || style === 'divorced-shared'
        });
      } else {
        const e = pEdges[0];
        const pp = pos.get(e.parentId);
        edges.push({
          id: e.id,
          from: { cx: pp.cx, cy: pp.cy + 53 },
          to: { cx: cp.cx, cy: cp.cy - 53 },
          relationType: e.relationType || 'kandung',
          style: 'single',
          custodyLabel: '',
          isCenter: false
        });
      }
    });

    return { nodes, edges, unionLines, genBands, width, height, gens, adj };
  }

  function findRelationship(idA, idB, persons, parentChild, unions, lang = 'id') {
    const adj = buildAdjacency(persons, parentChild, unions);
    if (!adj.byId.has(idA) || !adj.byId.has(idB)) {
      return { found: false, label: lang === 'en' ? 'Member not found' : 'Anggota tidak ditemukan', path: [] };
    }
    if (idA === idB) {
      return { found: true, label: lang === 'en' ? 'Same person' : 'Orang yang sama', path: [{ id: idA, name: formatDisplayName(adj.byId.get(idA)), step: '' }] };
    }

    const queue = [[{ id: idA, rel: null }]];
    const visited = new Set([idA]);

    while (queue.length > 0) {
      const path = queue.shift();
      const last = path[path.length - 1];
      if (last.id === idB) {
        const steps = path.slice(1).map((s) => s.rel);
        const label = classifyKinship(steps, adj.byId.get(idB), lang);
        const namedPath = path.map((s) => ({ id: s.id, name: formatDisplayName(adj.byId.get(s.id)), step: s.rel || '' }));
        return { found: true, label, steps, path: namedPath };
      }

      const neighbors = [];
      (adj.parentsOf.get(last.id) || []).forEach((p) => neighbors.push({ id: p.id, rel: 'UP' }));
      (adj.childrenOf.get(last.id) || []).forEach((c) => neighbors.push({ id: c.id, rel: 'DOWN' }));
      (adj.spousesOf.get(last.id) || []).forEach((sp) => neighbors.push({ id: sp.id, rel: 'SPOUSE' }));

      for (const n of neighbors) {
        if (!visited.has(n.id)) {
          visited.add(n.id);
          queue.push(path.concat([n]));
        }
      }
    }

    return {
      found: false,
      label: lang === 'en' ? 'No direct link found in tree' : 'Belum terhubung dalam pohon keluarga ini',
      path: []
    };
  }

  function classifyKinship(steps, targetPerson, lang = 'id') {
    const code = steps.join('-');
    const isMale = targetPerson && targetPerson.gender === 'L';
    const isFemale = targetPerson && targetPerson.gender === 'P';

    if (lang === 'en') {
      const mapEn = {
        'UP': isMale ? 'Father' : isFemale ? 'Mother' : 'Parent',
        'DOWN': isMale ? 'Son' : isFemale ? 'Daughter' : 'Child',
        'SPOUSE': isMale ? 'Husband' : isFemale ? 'Wife' : 'Spouse',
        'UP-DOWN': isMale ? 'Brother' : isFemale ? 'Sister' : 'Sibling',
        'UP-UP': isMale ? 'Grandfather' : isFemale ? 'Grandmother' : 'Grandparent',
        'DOWN-DOWN': 'Grandchild',
        'UP-UP-UP': 'Great-Grandparent',
        'DOWN-DOWN-DOWN': 'Great-Grandchild',
        'UP-UP-DOWN': isMale ? 'Uncle' : isFemale ? 'Aunt' : 'Uncle/Aunt',
        'UP-DOWN-DOWN': isMale ? 'Nephew' : isFemale ? 'Niece' : 'Nephew/Niece',
        'UP-UP-DOWN-DOWN': 'First Cousin',
        'SPOUSE-UP': 'Parent-in-Law',
        'UP-SPOUSE': 'Step-Parent',
        'DOWN-SPOUSE': 'Child-in-Law',
        'SPOUSE-DOWN': 'Step-Child',
        'UP-DOWN-SPOUSE': 'Sibling-in-Law',
        'SPOUSE-UP-DOWN': 'Sibling-in-Law'
      };
      if (mapEn[code]) return mapEn[code];
    } else {
      const mapId = {
        'UP': isMale ? 'Ayah' : isFemale ? 'Ibu' : 'Orang Tua',
        'DOWN': isMale ? 'Anak Laki-laki' : isFemale ? 'Anak Perempuan' : 'Anak',
        'SPOUSE': isMale ? 'Suami' : isFemale ? 'Istri' : 'Pasangan',
        'UP-DOWN': isMale ? 'Saudara Laki-laki' : isFemale ? 'Saudara Perempuan' : 'Saudara Kandung',
        'UP-UP': isMale ? 'Kakek' : isFemale ? 'Nenek' : 'Kakek/Nenek',
        'DOWN-DOWN': 'Cucu',
        'UP-UP-UP': 'Buyut (Leluhur Gen 4)',
        'DOWN-DOWN-DOWN': 'Cicit',
        'UP-UP-UP-UP': 'Canggah (Gen 5)',
        'UP-UP-DOWN': isMale ? 'Paman' : isFemale ? 'Bibi' : 'Paman/Bibi',
        'UP-DOWN-DOWN': 'Keponakan',
        'UP-UP-DOWN-DOWN': 'Sepupu Pertama',
        'SPOUSE-UP': 'Mertua',
        'UP-SPOUSE': 'Orang Tua Tiri',
        'DOWN-SPOUSE': 'Menantu',
        'SPOUSE-DOWN': 'Anak Tiri',
        'UP-DOWN-SPOUSE': 'Ipar',
        'SPOUSE-UP-DOWN': 'Ipar'
      };
      if (mapId[code]) return mapId[code];
    }

    const ups = steps.filter((s) => s === 'UP').length;
    const downs = steps.filter((s) => s === 'DOWN').length;
    const spouses = steps.filter((s) => s === 'SPOUSE').length;

    if (spouses === 0) {
      if (downs === 0 && ups >= 4) return lang === 'en' ? `${ups - 2}x Great-Grandparent` : `Leluhur (${ups} generasi di atas)`;
      if (ups === 0 && downs >= 4) return lang === 'en' ? `Descendant (${downs} gen down)` : `Keturunan (${downs} generasi di bawah)`;
      return lang === 'en' ? `Relative (${ups} up, ${downs} down)` : `Kerabat (${ups} naik, ${downs} turun)`;
    }
    return lang === 'en' ? `Extended family via marriage (${steps.length} steps)` : `Kerabat melalui pernikahan (${steps.length} langkah)`;
  }

  global.FamilyGraph = {
    getGenerationLabel,
    extractYear,
    normalizeDateIso,
    formatDisplayName,
    formatYears,
    buildAdjacency,
    validateParentChild,
    findPossibleDuplicates,
    computeGenerations,
    findLineageMatches,
    buildFullLineage,
    computeTreeLayout,
    findRelationship
  };
})(window);
