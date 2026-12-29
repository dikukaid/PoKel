/**
 * export.js — Ekspor GEDCOM (.ged), JSON Backup, & Impor JSON
 */
(function (global) {
  'use strict';

  function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportJson(snap) {
    const data = {
      app: 'Pohon Keluarga',
      schemaVersion: '1.0.0',
      exportedAt: new Date().toISOString(),
      treeName: snap.meta.treeName || 'Pohon Keluarga',
      rootPersonId: snap.meta.rootPersonId || '',
      persons: snap.persons,
      parentChild: snap.parentChild,
      unions: snap.unions
    };
    downloadFile(
      `pohon-keluarga-${new Date().toISOString().slice(0, 10)}.json`,
      JSON.stringify(data, null, 2),
      'application/json'
    );
  }

  function exportGedcom(snap) {
    const lines = [
      '0 HEAD',
      '1 SOUR PohonKeluargaApp',
      '2 NAME Pohon Keluarga Offline-First',
      '2 VERS 1.0.0',
      '1 GEDC',
      '2 VERS 5.5.1',
      '2 FORM LINEAGE-LINKED',
      '1 CHAR UTF-8'
    ];

    const idMap = new Map();
    snap.persons.forEach((p, idx) => {
      idMap.set(p.id, `@I${idx + 1}@`);
    });

    // Kumpulkan keluarga (berdasarkan pasangan atau orang tua tunggal)
    const famMap = new Map();
    let famCounter = 1;

    snap.unions.forEach((u) => {
      const key = [u.partner1Id, u.partner2Id].sort().join('|');
      if (!famMap.has(key)) {
        famMap.set(key, {
          fid: `@F${famCounter++}@`,
          p1: u.partner1Id,
          p2: u.partner2Id,
          children: new Set(),
          union: u
        });
      }
    });

    // Kaitkan anak ke keluarga pasangan orang tuanya
    const parentsByChild = new Map();
    snap.parentChild.forEach((e) => {
      if (!parentsByChild.has(e.childId)) parentsByChild.set(e.childId, []);
      parentsByChild.get(e.childId).push(e.parentId);
    });

    parentsByChild.forEach((pids, cid) => {
      if (pids.length >= 2) {
        const key = [pids[0], pids[1]].sort().join('|');
        if (!famMap.has(key)) {
          famMap.set(key, { fid: `@F${famCounter++}@`, p1: pids[0], p2: pids[1], children: new Set(), union: null });
        }
        famMap.get(key).children.add(cid);
      } else if (pids.length === 1) {
        const key = pids[0] + '|SINGLE';
        if (!famMap.has(key)) {
          famMap.set(key, { fid: `@F${famCounter++}@`, p1: pids[0], p2: null, children: new Set(), union: null });
        }
        famMap.get(key).children.add(cid);
      }
    });

    snap.persons.forEach((p) => {
      const iid = idMap.get(p.id);
      if (!iid) return;
      lines.push(`0 ${iid} INDI`);
      const nameParts = (p.fullName || 'Belum diketahui').trim().split(/\s+/);
      const surname = p.clan || (nameParts.length > 1 ? nameParts.slice(-1)[0] : '');
      const given = p.clan ? p.fullName : (nameParts.length > 1 ? nameParts.slice(0, -1).join(' ') : p.fullName);
      lines.push(`1 NAME ${given || ''} /${surname || ''}/`);
      if (p.nickname) lines.push(`2 NICK ${p.nickname}`);
      if (p.title) lines.push(`1 TITL ${p.title}`);
      lines.push(`1 SEX ${p.gender === 'L' ? 'M' : p.gender === 'P' ? 'F' : 'U'}`);
      if (p.birthDate || p.birthPlace) {
        lines.push('1 BIRT');
        if (p.birthDate) lines.push(`2 DATE ${p.birthDate}`);
        if (p.birthPlace) lines.push(`2 PLAC ${p.birthPlace}`);
      }
      if (!p.isAlive) {
        lines.push('1 DEAT');
        if (p.deathDate) lines.push(`2 DATE ${p.deathDate}`);
        if (p.burialPlace) lines.push(`2 PLAC ${p.burialPlace}`);
      }
      if (p.bio) {
        lines.push(`1 NOTE ${p.bio.replace(/\r?\n/g, ' ')}`);
      }
      famMap.forEach((fam) => {
        if (fam.p1 === p.id || fam.p2 === p.id) lines.push(`1 FAMS ${fam.fid}`);
        if (fam.children.has(p.id)) lines.push(`1 FAMC ${fam.fid}`);
      });
    });

    famMap.forEach((fam) => {
      lines.push(`0 ${fam.fid} FAM`);
      if (fam.p1 && idMap.has(fam.p1)) lines.push(`1 HUSB ${idMap.get(fam.p1)}`);
      if (fam.p2 && idMap.has(fam.p2)) lines.push(`1 WIFE ${idMap.get(fam.p2)}`);
      if (fam.union && fam.union.startDate) {
        lines.push('1 MARR');
        lines.push(`2 DATE ${fam.union.startDate}`);
      }
      fam.children.forEach((cid) => {
        if (idMap.has(cid)) lines.push(`1 CHIL ${idMap.get(cid)}`);
      });
    });

    lines.push('0 TRLR');
    downloadFile(
      `pohon-keluarga-${new Date().toISOString().slice(0, 10)}.ged`,
      lines.join('\r\n'),
      'text/plain;charset=utf-8'
    );
  }

  global.FamilyExport = {
    exportJson,
    exportGedcom
  };
})(window);
