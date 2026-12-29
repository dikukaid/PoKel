/**
 * db.js — IndexedDB Offline-First Store & Auto-Sync Engine
 * Menyimpan semua data lokal di browser, mencatat antrean operasi (syncQueue),
 * dan menyinkronkan otomatis ke Google Apps Script saat koneksi kembali.
 */
(function (global) {
  'use strict';

  const DB_NAME = 'PohonKeluargaDB';
  const DB_VERSION = 1;
  const STORES = ['persons', 'parentChild', 'unions', 'auditLog', 'syncQueue', 'meta'];

  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('persons')) {
          db.createObjectStore('persons', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('parentChild')) {
          db.createObjectStore('parentChild', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('unions')) {
          db.createObjectStore('unions', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('auditLog')) {
          db.createObjectStore('auditLog', { keyPath: 'logId' });
        }
        if (!db.objectStoreNames.contains('syncQueue')) {
          const sq = db.createObjectStore('syncQueue', { keyPath: 'opId' });
          sq.createIndex('createdAt', 'createdAt', { unique: false });
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function uuid(prefix) {
    return (prefix || 'ID') + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }

  class FamilyDB {
    constructor() {
      this.db = null;
      this.syncing = false;
      this.syncTimer = null;
      this.simulatedOffline = false;
      this.onChange = null;
      this.onSyncStatus = null;
    }

    async init() {
      this.db = await openDB();
      window.addEventListener('online', () => {
        if (!this.simulatedOffline) {
          this.emitStatus('online-reconnected');
          this.scheduleSync(300);
        }
      });
      window.addEventListener('offline', () => {
        this.emitStatus('offline');
      });
      // Sinkronisasi berkala setiap 45 detik jika ada antrean & sedang online
      setInterval(async () => {
        if (this.isOnline()) {
          const q = await this.getAll('syncQueue');
          if (q.length > 0 && !this.syncing) {
            this.syncNow();
          }
        }
      }, 45000);
      return this;
    }

    isOnline() {
      return navigator.onLine && !this.simulatedOffline;
    }

    setSimulatedOffline(flag) {
      this.simulatedOffline = !!flag;
      if (this.isOnline()) {
        this.emitStatus('online-reconnected');
        this.scheduleSync(400);
      } else {
        this.emitStatus('offline');
      }
    }

    emitStatus(state, detail) {
      if (typeof this.onSyncStatus === 'function') {
        this.onSyncStatus({ state, detail: detail || null });
      }
    }

    async getAll(storeName) {
      return new Promise((resolve, reject) => {
        const tx = this.db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
    }

    async getOne(storeName, key) {
      return new Promise((resolve, reject) => {
        const tx = this.db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    }

    async putOne(storeName, obj) {
      return new Promise((resolve, reject) => {
        const tx = this.db.transaction(storeName, 'readwrite');
        const req = tx.objectStore(storeName).put(obj);
        req.onsuccess = () => resolve(obj);
        req.onerror = () => reject(req.error);
      });
    }

    async deleteOne(storeName, key) {
      return new Promise((resolve, reject) => {
        const tx = this.db.transaction(storeName, 'readwrite');
        const req = tx.objectStore(storeName).delete(key);
        req.onsuccess = () => resolve(true);
        req.onerror = () => reject(req.error);
      });
    }

    async clearStore(storeName) {
      return new Promise((resolve, reject) => {
        const tx = this.db.transaction(storeName, 'readwrite');
        const req = tx.objectStore(storeName).clear();
        req.onsuccess = () => resolve(true);
        req.onerror = () => reject(req.error);
      });
    }

    async getMeta(key, defaultValue = null) {
      const row = await this.getOne('meta', key);
      return row ? row.value : defaultValue;
    }

    async setMeta(key, value) {
      return this.putOne('meta', { key, value });
    }

    async getSnapshot() {
      const [persons, parentChild, unions, auditLog, syncQueue, metaRows] = await Promise.all([
        this.getAll('persons'),
        this.getAll('parentChild'),
        this.getAll('unions'),
        this.getAll('auditLog'),
        this.getAll('syncQueue'),
        this.getAll('meta')
      ]);
      const meta = {};
      metaRows.forEach((m) => { meta[m.key] = m.value; });
      return {
        persons: persons.filter((p) => !p.deleted),
        allPersons: persons,
        parentChild: parentChild.filter((e) => !e.deleted),
        unions: unions.filter((u) => !u.deleted),
        auditLog: auditLog.sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || '')),
        syncQueue: syncQueue.sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || '')),
        meta
      };
    }

    async mutate(entity, action, record, summary) {
      const now = new Date().toISOString();
      const user = await this.getMeta('currentUser', null);
      const userEmail = (user && user.email) ? user.email : 'lokal@keluarga';

      const payload = Object.assign({}, record, {
        updatedAt: now,
        updatedBy: userEmail
      });

      if (action === 'DELETE') {
        payload.deleted = true;
      } else if (payload.deleted === undefined) {
        payload.deleted = false;
      }

      if (entity === 'meta') {
        await this.putOne('meta', { key: payload.key, value: payload.value });
      } else {
        await this.putOne(entity, payload);
      }

      const opId = uuid('OP');
      await this.putOne('syncQueue', {
        opId,
        entity,
        action,
        payload,
        summary: summary || `${action} ${entity}`,
        createdAt: now
      });

      await this.putOne('auditLog', {
        logId: uuid('LOG'),
        opId,
        timestamp: now,
        userEmail,
        entity,
        entityId: payload.id || payload.key || '',
        action,
        summary: summary || `${action} ${entity}`,
        afterJson: JSON.stringify(payload).slice(0, 1000)
      });

      if (typeof this.onChange === 'function') this.onChange();
      this.scheduleSync(800);
      return payload;
    }

    scheduleSync(delayMs = 800) {
      if (this.syncTimer) clearTimeout(this.syncTimer);
      this.syncTimer = setTimeout(() => {
        if (this.isOnline()) this.syncNow();
      }, delayMs);
    }

    async getGasUrl() {
      return (await this.getMeta('gasUrl', '') || '').trim();
    }

    async callGas(gasUrl, bodyObj) {
      // Menggunakan text/plain agar terhindar dari CORS preflight OPTIONS di Google Apps Script
      const resp = await fetch(gasUrl, {
        method: 'POST',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(bodyObj)
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      return await resp.json();
    }

    async syncNow(forceManual = false) {
      const gasUrl = await this.getGasUrl();
      if (!gasUrl) {
        this.emitStatus(this.isOnline() ? 'local-only' : 'offline');
        return { ok: false, reason: 'no-url' };
      }
      if (!this.isOnline()) {
        this.emitStatus('offline');
        return { ok: false, reason: 'offline' };
      }
      if (this.syncing) return { ok: false, reason: 'busy' };

      this.syncing = true;
      const queue = (await this.getAll('syncQueue')).sort((a, b) =>
        (a.createdAt || '').localeCompare(b.createdAt || '')
      );
      this.emitStatus('syncing', { pending: queue.length });

      try {
        const lastSyncAt = await this.getMeta('lastSyncAt', '');
        const user = await this.getMeta('currentUser', null);
        const userEmail = (user && user.email) ? user.email : 'lokal@keluarga';

        let result;
        if (queue.length > 0) {
          result = await this.callGas(gasUrl, {
            action: 'syncBatch',
            userEmail,
            since: lastSyncAt,
            ops: queue
          });
        } else {
          result = await this.callGas(gasUrl, {
            action: 'pull',
            since: forceManual ? '' : lastSyncAt
          });
        }

        if (!result || !result.ok) {
          throw new Error((result && result.error) || 'Respons server tidak valid');
        }

        // Hapus operasi yang sudah dikonfirmasi server
        const ackIds = new Set(result.ackOpIds || []);
        for (const op of queue) {
          if (ackIds.has(op.opId)) {
            await this.deleteOne('syncQueue', op.opId);
          }
        }

        // Kumpulkan entityId yang masih punya antrean lokal agar tidak tertimpa
        const remainingQueue = await this.getAll('syncQueue');
        const dirtyIds = new Set(remainingQueue.map((q) => q.payload && (q.payload.id || q.payload.key)).filter(Boolean));

        // Merge delta dari server ke IndexedDB (Last-Write-Wins)
        const mergeTable = async (store, rows) => {
          if (!Array.isArray(rows)) return;
          for (const remote of rows) {
            if (!remote.id || dirtyIds.has(remote.id)) continue;
            const local = await this.getOne(store, remote.id);
            if (!local) {
              await this.putOne(store, remote);
            } else {
              const lt = Date.parse(local.updatedAt || '') || 0;
              const rt = Date.parse(remote.updatedAt || '') || 0;
              if (rt >= lt) {
                await this.putOne(store, remote);
              }
            }
          }
        };

        await mergeTable('persons', result.persons);
        await mergeTable('parentChild', result.parentChild);
        await mergeTable('unions', result.unions);

        if (Array.isArray(result.auditLog)) {
          for (const log of result.auditLog) {
            if (log.logId) await this.putOne('auditLog', log);
          }
        }

        if (result.meta && result.meta.treeName) {
          await this.setMeta('treeName', result.meta.treeName);
        }

        const serverTime = result.serverTime || new Date().toISOString();
        await this.setMeta('lastSyncAt', serverTime);

        this.syncing = false;
        this.emitStatus('synced', {
          lastSyncAt: serverTime,
          conflicts: (result.conflicts || []).length,
          pushed: ackIds.size
        });
        if (typeof this.onChange === 'function') this.onChange();
        return { ok: true, pushed: ackIds.size, conflicts: result.conflicts || [] };
      } catch (err) {
        this.syncing = false;
        this.emitStatus('error', { message: err.message || String(err) });
        return { ok: false, error: err.message || String(err) };
      }
    }

    async uploadFullSnapshotToGas() {
      const gasUrl = await this.getGasUrl();
      if (!gasUrl) throw new Error('URL Google Apps Script belum diisi.');
      if (!this.isOnline()) throw new Error('Sedang offline. Sambungkan internet terlebih dahulu.');

      const snap = await this.getSnapshot();
      const user = await this.getMeta('currentUser', null);
      const result = await this.callGas(gasUrl, {
        action: 'replaceAll',
        userEmail: (user && user.email) ? user.email : 'pemilik@keluarga',
        treeName: snap.meta.treeName || 'Pohon Keluarga',
        persons: snap.allPersons,
        parentChild: await this.getAll('parentChild'),
        unions: await this.getAll('unions')
      });

      if (!result || !result.ok) throw new Error((result && result.error) || 'Gagal mengunggah.');
      await this.clearStore('syncQueue');
      await this.setMeta('lastSyncAt', result.serverTime || new Date().toISOString());
      this.emitStatus('synced', { lastSyncAt: result.serverTime });
      if (typeof this.onChange === 'function') this.onChange();
      return result;
    }

    async clearAllData() {
      for (const s of ['persons', 'parentChild', 'unions', 'auditLog', 'syncQueue']) {
        await this.clearStore(s);
      }
      await this.setMeta('rootPersonId', '');
      if (typeof this.onChange === 'function') this.onChange();
    }

    async loadDemoData() {
      await this.clearAllData();
      const now = new Date().toISOString();
      const by = 'demo@keluarga';

      const persons = [
        // Generasi 1 (Orang Awal)
        { id: 'P_G1_1', fullName: 'Budi Santoso', nickname: 'Budi', gender: 'L', birthDate: '1995-04-12', birthPlace: 'Yogyakarta', isAlive: true, deathDate: '', burialPlace: '', title: 'S.Kom', clan: '', parentSuffix: 'bin Hendra', bio: 'Penyusun awal silsilah keluarga.', isUnknown: false, isRoot: true, updatedAt: now, updatedBy: by, deleted: false },
        { id: 'P_G1_2', fullName: 'Rina Puspitasari', nickname: 'Rina', gender: 'P', birthDate: '1998-09-21', birthPlace: 'Yogyakarta', isAlive: true, deathDate: '', burialPlace: '', title: '', clan: '', parentSuffix: 'binti Hendra', bio: 'Adik kandung Budi.', isUnknown: false, isRoot: false, updatedAt: now, updatedBy: by, deleted: false },
        // Generasi 2 (Orang Tua & Paman/Bibi)
        { id: 'P_G2_1', fullName: 'Hendra Wijaya', nickname: 'Pak Hendra', gender: 'L', birthDate: '1966-07-03', birthPlace: 'Sleman', isAlive: true, deathDate: '', burialPlace: '', title: 'Ir.', clan: '', parentSuffix: 'bin Ahmad', bio: 'Ayah dari Budi dan Rina.', isUnknown: false, isRoot: false, updatedAt: now, updatedBy: by, deleted: false },
        { id: 'P_G2_2', fullName: 'Sri Wahyuni', nickname: 'Bu Sri', gender: 'P', birthDate: '1969-11-15', birthPlace: 'Klaten', isAlive: true, deathDate: '', burialPlace: '', title: 'Dra.', clan: '', parentSuffix: 'binti Darto', bio: 'Ibu dari Budi dan Rina.', isUnknown: false, isRoot: false, updatedAt: now, updatedBy: by, deleted: false },
        { id: 'P_G2_3', fullName: 'Agus Wijaya', nickname: 'Om Agus', gender: 'L', birthDate: '1970-02-18', birthPlace: 'Sleman', isAlive: true, deathDate: '', burialPlace: '', title: '', clan: '', parentSuffix: 'bin Ahmad', bio: 'Adik kandung Pak Hendra (Paman).', isUnknown: false, isRoot: false, updatedAt: now, updatedBy: by, deleted: false },
        // Generasi 3 (Kakek & Nenek)
        { id: 'P_G3_1', fullName: 'Ahmad Wijaya', nickname: 'Mbah Ahmad', gender: 'L', birthDate: '1938-01-01', birthPlace: 'Bantul', isAlive: false, deathDate: '2014-08-19', burialPlace: 'TPU Imogiri', title: 'H.', clan: '', parentSuffix: '', bio: 'Kakek dari garis ayah.', isUnknown: false, isRoot: false, updatedAt: now, updatedBy: by, deleted: false },
        { id: 'P_G3_2', fullName: 'Siti Aminah', nickname: 'Mbah Siti', gender: 'P', birthDate: '1942-05-10', birthPlace: 'Sleman', isAlive: false, deathDate: '2021-01-05', burialPlace: 'TPU Imogiri', title: 'Hj.', clan: '', parentSuffix: '', bio: 'Nenek dari garis ayah.', isUnknown: false, isRoot: false, updatedAt: now, updatedBy: by, deleted: false },
        { id: 'P_G3_3', fullName: 'Darto Suwarno', nickname: 'Mbah Darto', gender: 'L', birthDate: '1940-03-15', birthPlace: 'Klaten', isAlive: false, deathDate: '2010-05-11', burialPlace: 'Makam Klaten', title: '', clan: '', parentSuffix: '', bio: 'Kakek dari garis ibu.', isUnknown: false, isRoot: false, updatedAt: now, updatedBy: by, deleted: false },
        { id: 'P_G3_4', fullName: 'Belum diketahui', nickname: '', gender: 'P', birthDate: '', birthPlace: '', isAlive: false, deathDate: '', burialPlace: '', title: '', clan: '', parentSuffix: '', bio: 'Data nenek dari garis ibu akan dilengkapi setelah bertanya kepada keluarga di Klaten.', isUnknown: true, isRoot: false, updatedAt: now, updatedBy: by, deleted: false }
      ];

      const parentChild = [
        { id: 'PC_1', parentId: 'P_G2_1', childId: 'P_G1_1', relationType: 'kandung', custody: 'keduanya', updatedAt: now, updatedBy: by, deleted: false },
        { id: 'PC_2', parentId: 'P_G2_2', childId: 'P_G1_1', relationType: 'kandung', custody: 'keduanya', updatedAt: now, updatedBy: by, deleted: false },
        { id: 'PC_3', parentId: 'P_G2_1', childId: 'P_G1_2', relationType: 'kandung', custody: 'keduanya', updatedAt: now, updatedBy: by, deleted: false },
        { id: 'PC_4', parentId: 'P_G2_2', childId: 'P_G1_2', relationType: 'kandung', custody: 'keduanya', updatedAt: now, updatedBy: by, deleted: false },
        { id: 'PC_5', parentId: 'P_G3_1', childId: 'P_G2_1', relationType: 'kandung', custody: 'keduanya', updatedAt: now, updatedBy: by, deleted: false },
        { id: 'PC_6', parentId: 'P_G3_2', childId: 'P_G2_1', relationType: 'kandung', custody: 'keduanya', updatedAt: now, updatedBy: by, deleted: false },
        { id: 'PC_7', parentId: 'P_G3_1', childId: 'P_G2_3', relationType: 'kandung', custody: 'keduanya', updatedAt: now, updatedBy: by, deleted: false },
        { id: 'PC_8', parentId: 'P_G3_2', childId: 'P_G2_3', relationType: 'kandung', custody: 'keduanya', updatedAt: now, updatedBy: by, deleted: false },
        { id: 'PC_9', parentId: 'P_G3_3', childId: 'P_G2_2', relationType: 'kandung', custody: 'keduanya', updatedAt: now, updatedBy: by, deleted: false },
        { id: 'PC_10', parentId: 'P_G3_4', childId: 'P_G2_2', relationType: 'kandung', custody: 'keduanya', updatedAt: now, updatedBy: by, deleted: false }
      ];

      const unions = [
        { id: 'U_1', partner1Id: 'P_G2_1', partner2Id: 'P_G2_2', status: 'menikah', startDate: '1992-06-14', endDate: '', notes: '', updatedAt: now, updatedBy: by, deleted: false },
        { id: 'U_2', partner1Id: 'P_G3_1', partner2Id: 'P_G3_2', status: 'wafat', startDate: '1964-04-20', endDate: '2014-08-19', notes: '', updatedAt: now, updatedBy: by, deleted: false },
        { id: 'U_3', partner1Id: 'P_G3_3', partner2Id: 'P_G3_4', status: 'wafat', startDate: '', endDate: '', notes: '', updatedAt: now, updatedBy: by, deleted: false }
      ];

      for (const p of persons) await this.putOne('persons', p);
      for (const e of parentChild) await this.putOne('parentChild', e);
      for (const u of unions) await this.putOne('unions', u);
      await this.setMeta('rootPersonId', 'P_G1_1');
      await this.setMeta('treeName', 'Keluarga Besar Wijaya');
      await this.putOne('auditLog', {
        logId: uuid('LOG'),
        opId: 'DEMO_INIT',
        timestamp: now,
        userEmail: by,
        entity: 'meta',
        entityId: 'demo',
        action: 'CREATE',
        summary: 'Memuat contoh keluarga 3 generasi (9 anggota)'
      });

      if (typeof this.onChange === 'function') this.onChange();
    }
  }

  global.FamilyDB = FamilyDB;
  global.familyUuid = uuid;
})(window);
