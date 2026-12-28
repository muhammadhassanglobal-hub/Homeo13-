(() => {
  const APP = window.NEXORA_APP;
  if (!APP) return;
  const { $ } = APP;
  const SEED_TS = APP.SEED_TS || "2020-01-01T00:00:00.000Z";

  // =====================
  // SMART PER-RECORD CONFLICT-SAFE CLOUD MERGE ENGINE (v3.5 — Multi-Mobile Same-Gmail Fix)
  // Prevents concurrent sales/edits/adds/deletes on multiple mobiles or PCs from overwriting or blocking each other.
  // =====================
  function toCleanArray(val) {
    if (!val) return [];
    if (Array.isArray(val)) return val.filter((x) => x !== null && x !== undefined);
    if (typeof val === "object") return Object.values(val).filter((x) => x !== null && x !== undefined);
    return [];
  }

  function cleanStocksMap(stocksObj) {
    const out = {};
    if (!stocksObj || typeof stocksObj !== "object") return out;
    if (Array.isArray(stocksObj)) {
      stocksObj.forEach((v, idx) => {
        if (idx > 0 && v !== null && v !== undefined && !isNaN(Number(v))) {
          out[idx] = Number(v);
        }
      });
    } else {
      Object.keys(stocksObj).forEach((k) => {
        const v = stocksObj[k];
        if (k !== "0" && v !== null && v !== undefined && !isNaN(Number(v))) {
          out[k] = Number(v);
        }
      });
    }
    return out;
  }

  function isUntouchedDemoDB(dbObj) {
    if (!dbObj || typeof dbObj !== "object") return false;
    if (dbObj._is_seed_untouched === true) return true;
    const sName = dbObj.settings?.store_name || "";
    const prods = toCleanArray(dbObj.products);
    const sales = toCleanArray(dbObj.sales);
    const demoSkus = new Set([
      "SCH-ARN-200C-30ML", "SCH-ARN-200C-20ML", "MAS-ARN-200C-30ML", "SCH-BER-Q-30ML",
      "REC-R89-COMBO-30ML", "MAS-KAL-6X-25G", "KEN-NUX-30C-30ML", "SCH-CAL-Q-25G",
      "MAS-ALF-COMBO-120ML", "BUL-GLB-NA-BULK",
    ]);
    if (
      sName === "My Homeopathic Pharmacy & Clinic" &&
      prods.length === 10 &&
      prods.every((p) => p && demoSkus.has(p.sku)) &&
      sales.length <= 1 &&
      (!sales[0] || sales[0].invoice_no === "INV-20261216-0915")
    ) {
      return true;
    }
    return false;
  }

  function recordTimestamp(rec) {
    if (!rec || typeof rec !== "object") return "";
    return rec._updated_at || rec.deleted_at || rec.returned_at || rec.created_at || rec.last_sold_at || "";
  }

  function pickNewerRecord(a, b) {
    const ta = recordTimestamp(a);
    const tb = recordTimestamp(b);
    if (ta && tb) return tb >= ta ? b : a;
    if (tb && !ta) return b;
    if (ta && !tb) return a;
    return b;
  }

  function mergeArrayByKey(localArr, remoteArr, keyFn, preferLatestFn) {
    const map = new Map();
    const order = [];
    const insert = (item, source) => {
      if (!item || typeof item !== "object") return;
      const key = keyFn(item);
      if (!key) return;
      if (!map.has(key)) {
        map.set(key, { item, source });
        order.push(key);
      } else {
        const existing = map.get(key);
        const winner = preferLatestFn ? preferLatestFn(existing.item, item) : pickNewerRecord(existing.item, item);
        map.set(key, { item: winner, source: winner === item ? source : existing.source });
      }
    };
    toCleanArray(remoteArr).forEach((it) => insert(it, "remote"));
    toCleanArray(localArr).forEach((it) => insert(it, "local"));
    return order.map((k) => map.get(k).item);
  }

  function ensureUniqueNumericIds(list) {
    const used = new Set();
    let maxId = list.reduce((m, x) => Math.max(m, Number(x?.id || 0)), 0);
    return list.map((item) => {
      if (!item || typeof item !== "object") return item;
      const numId = Number(item.id || 0);
      if (!numId || used.has(numId)) {
        maxId += 1;
        used.add(maxId);
        return { ...item, id: maxId };
      }
      used.add(numId);
      return item;
    });
  }

  function mergeSaleRecord(a, b) {
    if (a.status === "returned" && b.status !== "returned") return a;
    if (b.status === "returned" && a.status !== "returned") return b;
    const ra = Number(a.refunded_total || 0);
    const rb = Number(b.refunded_total || 0);
    if (ra !== rb) return rb > ra ? b : a;
    return pickNewerRecord(a, b);
  }

  function mergeStringUnion(a, b, deletedLowerSet = null) {
    const set = new Set();
    const out = [];
    [...toCleanArray(a), ...toCleanArray(b)].forEach((v) => {
      const s = String(v || "").trim();
      if (!s) return;
      const low = s.toLowerCase();
      if (deletedLowerSet && deletedLowerSet.has(low)) return;
      if (!set.has(low)) {
        set.add(low);
        out.push(s);
      }
    });
    return out;
  }

  function isValidRemotePayload(data) {
    if (!data || typeof data !== "object") return false;
    return Boolean(Array.isArray(data.products) || data._cloud_synced_at || data._server_synced_at || data.settings);
  }

  function mergeCloudDB(localDB, remoteDB) {
    if (!isValidRemotePayload(remoteDB)) return localDB;
    if (!localDB || typeof localDB !== "object") return remoteDB;

    const localIsDemo = isUntouchedDemoDB(localDB);
    const remoteIsDemo = isUntouchedDemoDB(remoteDB);

    // Ensure arrays exist even if Firebase omitted empty arrays []
    remoteDB.products = toCleanArray(remoteDB.products);
    localDB.products = toCleanArray(localDB.products);

    // If local is untouched fresh demo install and remote has real shop data, adopt remote cleanly without resurrecting demo items
    if (localIsDemo && !remoteIsDemo) {
      const cleanRemote = JSON.parse(JSON.stringify(remoteDB));
      delete cleanRemote._is_seed_untouched;
      if (typeof APP.sanitizeAndDedupeDB === "function") APP.sanitizeAndDedupeDB(cleanRemote);
      APP.migrateUserPasswords(cleanRemote);
      return cleanRemote;
    }
    if (remoteIsDemo && !localIsDemo) {
      const cleanLocal = JSON.parse(JSON.stringify(localDB));
      delete cleanLocal._is_seed_untouched;
      if (typeof APP.sanitizeAndDedupeDB === "function") APP.sanitizeAndDedupeDB(cleanLocal);
      APP.migrateUserPasswords(cleanLocal);
      return cleanLocal;
    }

    if (typeof APP.sanitizeAndDedupeDB === "function") {
      APP.sanitizeAndDedupeDB(localDB);
      APP.sanitizeAndDedupeDB(remoteDB);
    }

    const localTs = localIsDemo ? SEED_TS : (localDB._local_updated_at || "");
    const remoteTs = remoteIsDemo ? SEED_TS : (remoteDB._cloud_synced_at || remoteDB._server_synced_at || remoteDB._local_updated_at || "");
    const primary = remoteTs >= localTs ? remoteDB : localDB;
    const secondary = primary === remoteDB ? localDB : remoteDB;

    // Settings: compare explicit settings._updated_at first so untouched demo settings never overwrite customized shop profile
    const localSetTs = localIsDemo ? SEED_TS : (localDB.settings?._updated_at || localTs);
    const remoteSetTs = remoteIsDemo ? SEED_TS : (remoteDB.settings?._updated_at || remoteTs);
    const mergedSettings = remoteSetTs >= localSetTs
      ? { ...(localDB.settings || {}), ...(remoteDB.settings || {}) }
      : { ...(remoteDB.settings || {}), ...(localDB.settings || {}) };

    const mergedSales = mergeArrayByKey(
      localDB.sales,
      remoteDB.sales,
      (s) => s.invoice_no || String(s.id || ""),
      mergeSaleRecord
    ).sort((x, y) => String(y.created_at || "").localeCompare(String(x.created_at || "")));

    const expenseKeyFn = (e) => e._uid || (String(e.id || "") + "::" + String(e.created_at || ""));
    const mergedDeletedExpenseKeys = mergeStringUnion(localDB._deleted_expense_keys, remoteDB._deleted_expense_keys);
    const delExpSet = new Set(mergedDeletedExpenseKeys.map((k) => k.toLowerCase()));
    const mergedExpenses = mergeArrayByKey(
      localDB.expenses,
      remoteDB.expenses,
      expenseKeyFn,
      pickNewerRecord
    )
      .filter((e) => !delExpSet.has(expenseKeyFn(e).toLowerCase()))
      .sort((x, y) => String(y.created_at || "").localeCompare(String(x.created_at || "")));

    const mergedAudit = mergeArrayByKey(
      localDB.auditLogs,
      remoteDB.auditLogs,
      (a) => String(a.created_at || "") + "::" + String(a.action || "") + "::" + String(a.details || ""),
      pickNewerRecord
    )
      .sort((x, y) => String(y.created_at || "").localeCompare(String(x.created_at || "")))
      .slice(0, 500);

    const productMergeKey = (p) => {
      if (!p || typeof p !== "object") return "";
      const b = String(p.brand || "").trim().toLowerCase();
      const n = String(p.name || "").trim().toLowerCase();
      const pt = String(p.potency || "").trim().toLowerCase();
      const pk = String(p.pack_size || "").trim().toLowerCase();
      if (b || n) return `${b}|${n}|${pt}|${pk}`;
      return String(p.sku || p.id || "");
    };

    const rawPermDeletedSkus = mergeStringUnion(localDB._permanently_deleted_skus, remoteDB._permanently_deleted_skus);
    const localPermSet = new Set(toCleanArray(localDB._permanently_deleted_skus));
    const remotePermSet = new Set(toCleanArray(remoteDB._permanently_deleted_skus));
    const mergedPermMap = {};
    const absorbPermMap = (mapObj, setObj, fallbackSideTs) => {
      if (mapObj && typeof mapObj === "object") {
        Object.keys(mapObj).forEach((k) => {
          const t = String(mapObj[k] || "");
          if (t && (!mergedPermMap[k] || t > mergedPermMap[k])) mergedPermMap[k] = t;
        });
      }
      setObj.forEach((k) => {
        const t = (mapObj && mapObj[k]) || fallbackSideTs || SEED_TS;
        if (t && (!mergedPermMap[k] || t > mergedPermMap[k])) mergedPermMap[k] = t;
      });
    };
    absorbPermMap(localDB._permanently_deleted_at, localPermSet, localTs);
    absorbPermMap(remoteDB._permanently_deleted_at, remotePermSet, remoteTs);
    const permDelSet = new Set([...rawPermDeletedSkus, ...Object.keys(mergedPermMap)]);

    const mergedProducts = ensureUniqueNumericIds(
      mergeArrayByKey(
        localDB.products,
        remoteDB.products,
        productMergeKey,
        (a, b) => {
          const winner = pickNewerRecord(a, b);
          const other = winner === a ? b : a;
          const mergedRec = {
            ...other,
            ...winner,
            stocks: { ...cleanStocksMap(other.stocks), ...cleanStocksMap(winner.stocks) },
          };
          if (mergedRec.is_active) delete mergedRec.deleted_at;
          return mergedRec;
        }
      ).filter((p) => {
        if (!p) return false;
        const k = productMergeKey(p);
        const isPermDel = permDelSet.has(k) || (p.sku && permDelSet.has(p.sku));
        if (!isPermDel) return true;
        if (!p.is_active) return false;
        const delTs = mergedPermMap[k] || (p.sku && mergedPermMap[p.sku]) || "";
        const recTs = recordTimestamp(p);
        // Keep ONLY if re-added strictly AFTER the permanent deletion timestamp
        return Boolean(recTs && delTs && recTs > delTs);
      })
    );

    const activeMergeKeys = new Set(mergedProducts.filter((p) => p && p.is_active).map(productMergeKey));
    const activeMergeSkus = new Set(mergedProducts.filter((p) => p && p.is_active && p.sku).map((p) => p.sku));
    const permDeletedSkus = Array.from(permDelSet).filter((k) => !activeMergeKeys.has(k) && !activeMergeSkus.has(k));
    const finalPermMap = {};
    permDeletedSkus.forEach((k) => { if (mergedPermMap[k]) finalPermMap[k] = mergedPermMap[k]; });

    const customerMergeKey = (c) => {
      if (!c || typeof c !== "object") return "";
      if (c._uid) return c._uid;
      if (
        Number(c.id) >= 1 &&
        Number(c.id) <= 3 &&
        (c.name === "Walk-in Patient" || String(c.name || "").includes("Muhammad Tariq") || String(c.name || "").includes("Homeopathic Clinic"))
      ) {
        return "seed_cust_" + c.id;
      }
      const ph = String(c.phone || "").replace(/\D/g, "");
      const nm = String(c.name || "").trim().toLowerCase();
      if (nm || ph) return `cust:${nm}|${ph}`;
      return String(c.id || "");
    };

    const supplierMergeKey = (s) => {
      if (!s || typeof s !== "object") return "";
      if (s._uid) return s._uid;
      if (Number(s.id) >= 1 && Number(s.id) <= 2 && (String(s.name || "").includes("Schwabe") || String(s.name || "").includes("Masood"))) {
        return "seed_sup_" + s.id;
      }
      const nm = String(s.name || "").trim().toLowerCase();
      const co = String(s.company || "").trim().toLowerCase();
      if (nm || co) return `sup:${nm}|${co}`;
      return String(s.id || "");
    };

    const prescriptionMergeKey = (r) => {
      if (!r || typeof r !== "object") return "";
      return r._uid || (r.code ? "rx:" + String(r.code).trim().toLowerCase() : "") || ("rxn:" + String(r.name || "").trim().toLowerCase()) || String(r.id || "");
    };

    const branchMergeKey = (b) => {
      if (!b || typeof b !== "object") return "";
      if (b._uid) return b._uid;
      if (Number(b.id) === 1 || Number(b.id) === 2) return "seed_br_" + b.id;
      return ("br:" + String(b.name || "").trim().toLowerCase()) || String(b.id || "");
    };

    const mergedCustomers = ensureUniqueNumericIds(mergeArrayByKey(localDB.customers, remoteDB.customers, customerMergeKey, pickNewerRecord));
    const mergedSuppliers = ensureUniqueNumericIds(mergeArrayByKey(localDB.suppliers, remoteDB.suppliers, supplierMergeKey, pickNewerRecord));
    const mergedPurchases = mergeArrayByKey(localDB.purchases, remoteDB.purchases, (p) => p.po_no || (String(p.id || "") + "::" + String(p.created_at || "")), pickNewerRecord);
    const mergedTransfers = mergeArrayByKey(localDB.transfers, remoteDB.transfers, (t) => t.transfer_no || (String(t.id || "") + "::" + String(t.created_at || "")), pickNewerRecord);
    const mergedPrescriptions = ensureUniqueNumericIds(mergeArrayByKey(localDB.prescriptions, remoteDB.prescriptions, prescriptionMergeKey, pickNewerRecord));
    const mergedBranches = ensureUniqueNumericIds(mergeArrayByKey(localDB.branches, remoteDB.branches, branchMergeKey, pickNewerRecord));
    const mergedUsers = ensureUniqueNumericIds(mergeArrayByKey(localDB.users, remoteDB.users, (u) => String(u.username || "").trim().toLowerCase() || String(u.id || ""), pickNewerRecord));

    // Merge deleted master tombstones so deleted companies/categories/potencies/packings stay deleted across mobiles
    const localDelM = localDB._deleted_master || {};
    const remoteDelM = remoteDB._deleted_master || {};
    const mergedDeletedMaster = {
      companies: mergeStringUnion(localDelM.companies, remoteDelM.companies),
      categories: mergeStringUnion(localDelM.categories, remoteDelM.categories),
      potencies: mergeStringUnion(localDelM.potencies, remoteDelM.potencies),
      packings: mergeStringUnion(localDelM.packings, remoteDelM.packings),
    };
    // If the newer side's master explicitly contains an item, un-tombstone it
    const newerMaster = (remoteDB.master?._updated_at || remoteTs) >= (localDB.master?._updated_at || localTs) ? remoteDB.master : localDB.master;
    const newerCompNames = new Set(toCleanArray(newerMaster?.companies).map((c) => (typeof c === "object" ? String(c.name || "") : String(c || "")).trim().toLowerCase()).filter(Boolean));
    const newerCats = new Set(toCleanArray(newerMaster?.categories).map((x) => String(x || "").trim().toLowerCase()).filter(Boolean));
    const newerPots = new Set(toCleanArray(newerMaster?.potencies).map((x) => String(x || "").trim().toLowerCase()).filter(Boolean));
    const newerPacks = new Set(toCleanArray(newerMaster?.packings).map((x) => String(x || "").trim().toLowerCase()).filter(Boolean));

    const olderDelM = newerMaster === remoteDB.master ? localDelM : remoteDelM;
    const newerDelM = newerMaster === remoteDB.master ? remoteDelM : localDelM;
    const effectiveDelSet = (newerDelArr, olderDelArr, activeNewerSet) => {
      const s = new Set();
      toCleanArray(newerDelArr).forEach((v) => s.add(String(v).trim().toLowerCase()));
      toCleanArray(olderDelArr).forEach((v) => {
        const k = String(v).trim().toLowerCase();
        if (!activeNewerSet.has(k)) s.add(k);
      });
      return s;
    };

    const delCompSet = effectiveDelSet(newerDelM.companies, olderDelM.companies, newerCompNames);
    const delCatSet = effectiveDelSet(newerDelM.categories, olderDelM.categories, newerCats);
    const delPotSet = effectiveDelSet(newerDelM.potencies, olderDelM.potencies, newerPots);
    const delPackSet = effectiveDelSet(newerDelM.packings, olderDelM.packings, newerPacks);

    const mergeCompanyObjects = (listA, listB) => {
      const map = new Map();
      let cid = 1;
      [...toCleanArray(listA), ...toCleanArray(listB)].forEach((c) => {
        if (!c) return;
        const name = typeof c === "object" ? String(c.name || "").trim() : String(c).trim();
        const country = typeof c === "object" ? String(c.country || "").trim() : "";
        if (!name || name === "[object Object]") return;
        const k = name.toLowerCase();
        if (delCompSet.has(k)) return;
        if (!map.has(k)) map.set(k, { id: cid++, name, country });
        else if (country && !map.get(k).country) map.get(k).country = country;
      });
      return Array.from(map.values());
    };

    const mergedMasterTs = (remoteDB.master?._updated_at || "") >= (localDB.master?._updated_at || "")
      ? (remoteDB.master?._updated_at || localDB.master?._updated_at || SEED_TS)
      : localDB.master?._updated_at;

    const mergedMaster = {
      _updated_at: mergedMasterTs,
      companies: mergeCompanyObjects(primary.master?.companies, secondary.master?.companies),
      categories: mergeStringUnion(primary.master?.categories, secondary.master?.categories, delCatSet),
      potencies: mergeStringUnion(primary.master?.potencies, secondary.master?.potencies, delPotSet),
      packings: mergeStringUnion(primary.master?.packings, secondary.master?.packings, delPackSet),
    };

    const finalDeletedMaster = {
      companies: Array.from(delCompSet),
      categories: Array.from(delCatSet),
      potencies: Array.from(delPotSet),
      packings: Array.from(delPackSet),
    };

    const merged = {
      ...secondary,
      ...primary,
      settings: mergedSettings,
      master: mergedMaster,
      branches: mergedBranches,
      users: mergedUsers,
      products: mergedProducts,
      customers: mergedCustomers,
      suppliers: mergedSuppliers,
      prescriptions: mergedPrescriptions,
      purchases: mergedPurchases,
      transfers: mergedTransfers,
      sales: mergedSales,
      expenses: mergedExpenses,
      auditLogs: mergedAudit,
      _permanently_deleted_skus: permDeletedSkus,
      _permanently_deleted_at: finalPermMap,
      _deleted_master: finalDeletedMaster,
      _deleted_expense_keys: Array.from(delExpSet),
      _local_updated_at: remoteTs > localTs ? remoteTs : (localTs || new Date().toISOString()),
    };
    if (!localIsDemo || !remoteIsDemo) delete merged._is_seed_untouched;
    APP.migrateUserPasswords(merged);
    return merged;
  }

  APP.mergeCloudDB = mergeCloudDB;

  function refreshAllViewsAfterSync() {
    try {
      APP.applyBranding();
      APP.refreshBranchDropdown();
      APP.refreshAlerts();
      if (typeof APP.populatePosFilters === "function") APP.populatePosFilters();
      if (typeof APP.renderCustomerDropdown === "function") APP.renderCustomerDropdown();
      APP.rerenderActiveTab();
    } catch (_) {}
  }

  // =====================
  // MOBILE BOTTOM NAV + FLOATING CART BAR WIRING
  // =====================
  function setMobileCartOpen(open) {
    if ($("pos-cart-card")) $("pos-cart-card").classList.toggle("mobile-open", open);
    document.body.classList.toggle("mobile-cart-open", open);
  }

  window._onNexoraTabSwitched = function (name) {
    document.querySelectorAll(".mob-nav-btn[data-mob-tab]").forEach((b) => {
      b.classList.toggle("active", b.dataset.mobTab === name);
    });
    const fab = $("mobile-cart-fab");
    if (fab) fab.classList.toggle("hidden-fab", name !== "pos");
    setMobileCartOpen(false);
    if (name === "settings" && typeof refreshHistoryDateList === "function") {
      refreshHistoryDateList();
    }
    if (isFbConnected()) {
      fbCheckAndSyncNow();
    }
  };

  window._onNexoraTotalsRecalc = function (res) {
    const countEl = $("mobile-fab-count");
    const totalEl = $("mobile-fab-total");
    if (countEl) {
      const itemCount = APP.STATE.cart.length;
      countEl.textContent = `${itemCount} ${itemCount === 1 ? "item" : "items"}`;
    }
    if (totalEl) totalEl.textContent = APP.fmtMoney(res.grand);
  };

  document.querySelectorAll(".mob-nav-btn[data-mob-tab]").forEach((b) => {
    b.addEventListener("click", () => APP.switchTab(b.dataset.mobTab));
  });
  if ($("mob-nav-more-btn")) {
    $("mob-nav-more-btn").addEventListener("click", () => $("mobile-more-backdrop").classList.remove("hidden"));
  }
  if ($("mobile-more-close")) {
    $("mobile-more-close").addEventListener("click", () => $("mobile-more-backdrop").classList.add("hidden"));
  }
  if ($("mobile-more-backdrop")) {
    $("mobile-more-backdrop").addEventListener("click", (e) => {
      if (e.target === $("mobile-more-backdrop")) $("mobile-more-backdrop").classList.add("hidden");
    });
  }
  document.querySelectorAll(".mobile-more-item[data-more-tab]").forEach((b) => {
    b.addEventListener("click", () => {
      $("mobile-more-backdrop").classList.add("hidden");
      APP.switchTab(b.dataset.moreTab);
    });
  });
  if ($("mobile-cart-fab")) {
    $("mobile-cart-fab").addEventListener("click", () => setMobileCartOpen(true));
  }
  if ($("mobile-cart-close-btn")) {
    $("mobile-cart-close-btn").addEventListener("click", () => setMobileCartOpen(false));
  }

  // =====================
  // TOPBAR CLOUD STATUS INDICATOR
  // =====================
  function setTopbarCloudState(state, text) {
    const pill = $("topbar-cloud-pill");
    const txt = $("topbar-cloud-text");
    if (!pill || !txt) return;
    pill.className = "cloud-pill " + (state || "local");
    txt.textContent = text;
  }

  if ($("topbar-cloud-pill")) {
    $("topbar-cloud-pill").addEventListener("click", () => {
      if (isFbConnected()) fbCheckAndSyncNow(true);
      if (APP.STATE.user?.role === "admin") APP.switchTab("settings");
    });
  }

  // =====================
  // LOCAL / PC SERVER AUTOMATIC 2-WAY SYNC
  // (Ignores Capacitor Android's internal http://localhost WebView origin)
  // =====================
  const SYNC_CFG_KEY = "nexora_pos_sync_cfg_v26";
  const _isCapacitorNative = Boolean(window.Capacitor);
  const _isHttpOrigin = !_isCapacitorNative && window.location.protocol.startsWith("http") && window.location.hostname !== "";
  let SYNC_CFG = { url: _isHttpOrigin ? window.location.origin : "", autoSync: _isHttpOrigin, lastSynced: "" };
  try {
    const rawSync = localStorage.getItem(SYNC_CFG_KEY);
    if (rawSync) SYNC_CFG = { ...SYNC_CFG, ...JSON.parse(rawSync) };
    if (_isCapacitorNative && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test((SYNC_CFG.url || "").trim())) {
      SYNC_CFG.url = "";
      SYNC_CFG.autoSync = false;
    }
    if (!SYNC_CFG.url && _isHttpOrigin) SYNC_CFG.url = window.location.origin;
    if (_isHttpOrigin && SYNC_CFG.autoSync === undefined) SYNC_CFG.autoSync = true;
  } catch (_) {}

  function saveSyncCfg() {
    try { localStorage.setItem(SYNC_CFG_KEY, JSON.stringify(SYNC_CFG)); } catch (_) {}
  }

  function updateSyncStatusUI(msg) {
    const el = $("cloud-sync-status");
    if (el) el.textContent = msg;
  }

  let _serverDirty = false;
  let _serverPushing = false;
  async function pushSnapshotToServer(silent = false, keepalive = false) {
    const base = (SYNC_CFG.url || "").trim().replace(/\/+$/, "");
    if (!base || _serverPushing) {
      if (!base && !silent) APP.showToast("Enter your PC / Cloud Server URL first.", true);
      return;
    }
    _serverPushing = true;
    try {
      if (!keepalive) {
        try {
          const preRes = await fetch(`${base}/api/sync/snapshot`, { cache: "no-store" });
          if (preRes.ok) {
            const remoteData = await preRes.json();
            if (isValidRemotePayload(remoteData) && remoteData._server_synced_at && remoteData._server_synced_at !== SYNC_CFG.lastSynced) {
              const merged = mergeCloudDB(APP.getDB(), remoteData);
              APP.setDB(merged);
              refreshAllViewsAfterSync();
            }
          }
        } catch (_) {}
      }
      const db = APP.getDB();
      APP.migrateUserPasswords(db);
      const payload = { ...db, _schema_v: 26, _local_updated_at: db._local_updated_at || new Date().toISOString() };
      const bodyStr = JSON.stringify(payload);
      const res = await fetch(`${base}/api/sync/snapshot`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: bodyStr,
        keepalive: Boolean(keepalive && bodyStr.length < 60000),
      });
      if (!res.ok) throw new Error("Server returned " + res.status);
      const data = await res.json();
      _serverDirty = false;
      SYNC_CFG.lastSynced = data.synced_at || new Date().toISOString();
      saveSyncCfg();
      updateSyncStatusUI(`Auto-saved to server at ${new Date(SYNC_CFG.lastSynced).toLocaleTimeString()}`);
      if (!isFbConnected()) setTopbarCloudState("local", "Auto-Save Active");
      if (!silent) APP.showToast("Backup synced to server successfully!");
    } catch (err) {
      if (!silent) APP.showToast("Sync failed: check Server URL & Wi-Fi.", true);
    } finally {
      _serverPushing = false;
    }
  }

  async function pullSnapshotFromServer(silent = false) {
    const base = (SYNC_CFG.url || "").trim().replace(/\/+$/, "");
    if (!base) {
      if (!silent) APP.showToast("Enter your PC / Cloud Server URL to restore.", true);
      return false;
    }
    try {
      const res = await fetch(`${base}/api/sync/snapshot`, { cache: "no-store" });
      if (!res.ok) {
        if (!silent) throw new Error("No backup found on server (" + res.status + ")");
        return false;
      }
      const data = await res.json();
      if (!isValidRemotePayload(data)) {
        if (!silent) throw new Error("Invalid backup payload");
        return false;
      }
      const merged = mergeCloudDB(APP.getDB(), data);
      APP.setDB(merged);
      SYNC_CFG.lastSynced = data._server_synced_at || new Date().toISOString();
      saveSyncCfg();
      refreshAllViewsAfterSync();
      updateSyncStatusUI(`Auto-synced with server at ${new Date().toLocaleTimeString()}`);
      if (!silent) APP.showToast("All stock, master setup & receipt history restored!");
      return true;
    } catch (err) {
      if (!silent) APP.showToast("Restore failed: " + err.message, true);
      return false;
    }
  }

  if ($("cloud-sync-url")) {
    $("cloud-sync-url").value = SYNC_CFG.url || "";
    $("cloud-autosync-toggle").checked = Boolean(SYNC_CFG.autoSync);
    if (SYNC_CFG.lastSynced) updateSyncStatusUI(`Auto-saved: ${new Date(SYNC_CFG.lastSynced).toLocaleString()}`);
    $("cloud-sync-url").addEventListener("change", () => {
      SYNC_CFG.url = $("cloud-sync-url").value.trim();
      saveSyncCfg();
    });
    $("cloud-autosync-toggle").addEventListener("change", () => {
      SYNC_CFG.autoSync = $("cloud-autosync-toggle").checked;
      saveSyncCfg();
      APP.showToast(SYNC_CFG.autoSync ? "Auto-Sync enabled." : "Auto-Sync paused.");
    });
    $("cloud-push-btn").addEventListener("click", () => {
      SYNC_CFG.url = $("cloud-sync-url").value.trim();
      saveSyncCfg();
      pushSnapshotToServer(false);
    });
    $("cloud-pull-btn").addEventListener("click", () => {
      SYNC_CFG.url = $("cloud-sync-url").value.trim();
      saveSyncCfg();
      pullSnapshotFromServer(false);
    });
  }

  let _pullingSync = false;
  async function pollServerForUpdates() {
    if (!SYNC_CFG.autoSync || !SYNC_CFG.url || _pullingSync || _serverPushing) return;
    const base = SYNC_CFG.url.trim().replace(/\/+$/, "");
    if (!base) return;
    _pullingSync = true;
    try {
      const res = await fetch(`${base}/api/sync/snapshot`, { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      if (isValidRemotePayload(data) && data._server_synced_at && data._server_synced_at !== SYNC_CFG.lastSynced) {
        const merged = mergeCloudDB(APP.getDB(), data);
        APP.setDB(merged);
        SYNC_CFG.lastSynced = data._server_synced_at;
        saveSyncCfg();
        refreshAllViewsAfterSync();
        updateSyncStatusUI(`Live merged (Auto): ${new Date(SYNC_CFG.lastSynced).toLocaleTimeString()}`);
        if (_serverDirty) {
          setTimeout(() => pushSnapshotToServer(true), 400);
        }
      }
    } catch (_) {}
    finally { _pullingSync = false; }
  }
  setInterval(() => { if (!document.hidden) pollServerForUpdates(); }, 10000);

  // =====================
  // SAME GMAIL AUTOMATIC 2-WAY CLOUD SYNC WITH FAST TIMESTAMP POLLING & PER-RECORD MERGE (FIREBASE REST API)
  // =====================
  const FB_CFG_KEY = "nexora_pos_fb_sync_v26";
  const DEFAULT_FB_API_KEY = "AIzaSyBbUoMNytILrWrBPtIB7TS9nFNNjpy25Ns";
  const DEFAULT_FB_DB_URL = "https://nexora-homeo-default-rtdb.asia-southeast1.firebasedatabase.app";
  let FB_CFG = { apiKey: DEFAULT_FB_API_KEY, dbUrl: DEFAULT_FB_DB_URL, email: "", idToken: "", refreshToken: "", localId: "", lastSynced: "" };
  try {
    const rawFb = localStorage.getItem(FB_CFG_KEY);
    if (rawFb) {
      const parsedFb = JSON.parse(rawFb);
      FB_CFG = {
        ...FB_CFG,
        ...parsedFb,
        apiKey: parsedFb.apiKey || DEFAULT_FB_API_KEY,
        dbUrl: (parsedFb.dbUrl || DEFAULT_FB_DB_URL).replace(/\/+$/, ""),
      };
    }
  } catch (_) {}

  let _lastPermAlertAt = 0;

  function isFbConnected() {
    return Boolean((FB_CFG.idToken || FB_CFG.refreshToken) && FB_CFG.localId && FB_CFG.dbUrl);
  }

  function saveFbCfg() {
    try { localStorage.setItem(FB_CFG_KEY, JSON.stringify(FB_CFG)); } catch (_) {}
  }

  function reportFbRulesBlocked(statusCode, showPopup = false) {
    const helpMsg = `Firebase Permission Denied (HTTP ${statusCode}): Open console.firebase.google.com → Realtime Database → Rules, paste firebase.database.rules.json, and click Publish.`;
    if ($("fb-status-badge")) {
      $("fb-status-badge").textContent = `Rules Blocked (${statusCode}): ${FB_CFG.email}`;
      $("fb-status-badge").className = "badge badge-danger";
    }
    if ($("fb-sync-msg")) {
      $("fb-sync-msg").textContent = helpMsg;
      $("fb-sync-msg").style.color = "#fca5a5";
    }
    setTopbarCloudState("offline", `Cloud Blocked (${statusCode})`);
    const now = Date.now();
    if (showPopup || now - _lastPermAlertAt > 45000) {
      _lastPermAlertAt = now;
      APP.showToast("Firebase Rules blocked sync (HTTP " + statusCode + "). Publish firebase.database.rules.json in Firebase Console!", true);
    }
  }

  function updateFbUI(msg, isErr = false) {
    const connected = isFbConnected();
    if ($("fb-status-badge")) {
      $("fb-status-badge").textContent = connected ? `Auto-Sync ON: ${FB_CFG.email}` : "Not Connected";
      $("fb-status-badge").className = connected ? (isErr ? "badge badge-danger" : "badge badge-ok") : "badge badge-potency";
    }
    if ($("fb-push-btn")) $("fb-push-btn").classList.toggle("hidden", !connected);
    if ($("fb-pull-btn")) $("fb-pull-btn").classList.toggle("hidden", !connected);
    if ($("fb-logout-btn")) $("fb-logout-btn").classList.toggle("hidden", !connected);
    if ($("fb-manual-tools")) $("fb-manual-tools").classList.toggle("hidden", !connected);
    if (msg && $("fb-sync-msg")) {
      $("fb-sync-msg").textContent = msg;
      $("fb-sync-msg").style.color = isErr ? "#fca5a5" : "var(--text-muted)";
    }
    if (connected) {
      if (!isErr) {
        setTopbarCloudState(navigator.onLine === false ? "offline" : "", navigator.onLine === false ? "Offline (Saved Locally)" : "Cloud Auto-Sync ON");
      }
    } else {
      setTopbarCloudState("local", "Auto-Save Active");
    }
  }

  let _refreshingTokenPromise = null;
  async function fbRefreshTokenIfNeeded() {
    if (!FB_CFG.refreshToken || !FB_CFG.apiKey) return false;
    if (_refreshingTokenPromise) return _refreshingTokenPromise;
    _refreshingTokenPromise = (async () => {
      try {
        const res = await fetch(`https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(FB_CFG.apiKey)}`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(FB_CFG.refreshToken)}`,
        });
        if (!res.ok) return false;
        const d = await res.json();
        if (d.id_token) {
          FB_CFG.idToken = d.id_token;
          FB_CFG.refreshToken = d.refresh_token || FB_CFG.refreshToken;
          if (d.user_id) FB_CFG.localId = d.user_id;
          saveFbCfg();
          return true;
        }
      } catch (_) {}
      return false;
    })();
    try {
      return await _refreshingTokenPromise;
    } finally {
      _refreshingTokenPromise = null;
    }
  }

  async function fbAuthedFetch(pathSuffix, options = {}) {
    if (!FB_CFG.idToken && !(await fbRefreshTokenIfNeeded())) {
      return { ok: false, status: 401, data: null };
    }
    const buildUrl = () => {
      const sep = pathSuffix.includes("?") ? "&" : "?";
      return `${FB_CFG.dbUrl}${pathSuffix}${sep}auth=${encodeURIComponent(FB_CFG.idToken)}`;
    };
    let res = await fetch(buildUrl(), { cache: "no-store", ...options });
    if ((res.status === 401 || res.status === 403) && (await fbRefreshTokenIfNeeded())) {
      res = await fetch(buildUrl(), { cache: "no-store", ...options });
    }
    if (res.status === 401 || res.status === 403) {
      return { ok: false, status: res.status, permDenied: true, data: null };
    }
    if (!res.ok) {
      return { ok: false, status: res.status, data: null };
    }
    const data = await res.json();
    return { ok: true, status: res.status, data };
  }

  // Ultra-lightweight ~30-byte timestamp check so 2nd mobile detects updates in 1-4 seconds without downloading 4 MB every poll
  async function fbFetchRemoteTimestamp(showPermPopup = false) {
    const r = await fbAuthedFetch(`/shops/${encodeURIComponent(FB_CFG.localId)}/_cloud_synced_at.json`);
    if (r.permDenied) {
      reportFbRulesBlocked(r.status, showPermPopup);
      return { ok: false, permDenied: true, ts: "" };
    }
    if (!r.ok) return { ok: false, ts: "" };
    return { ok: true, ts: typeof r.data === "string" ? r.data : "" };
  }

  async function fbFetchRemoteRaw(showPermPopup = false) {
    const r = await fbAuthedFetch(`/shops/${encodeURIComponent(FB_CFG.localId)}.json`);
    if (r.permDenied) {
      reportFbRulesBlocked(r.status, showPermPopup);
      return { ok: false, permDenied: true, data: null };
    }
    if (!r.ok) return { ok: false, status: r.status, data: null };
    return { ok: true, status: r.status, data: r.data };
  }

  async function fbAuth(mode) {
    const email = ($("fb-email")?.value || "").trim();
    const password = ($("fb-password")?.value || "").trim();
    const apiKey = ($("fb-api-key")?.value || DEFAULT_FB_API_KEY).trim();
    const dbUrl = ($("fb-db-url")?.value || DEFAULT_FB_DB_URL).trim().replace(/\/+$/, "");
    if (!email || !password || !apiKey || !dbUrl) {
      APP.showToast("Enter Gmail, Password, Firebase API Key & Database URL first.", true);
      return;
    }
    let endpoint = mode === "signup" ? "accounts:signUp" : "accounts:signInWithPassword";
    try {
      let res = await fetch(`https://identitytoolkit.googleapis.com/v1/${endpoint}?key=${encodeURIComponent(apiKey)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, returnSecureToken: true }),
      });
      let data = await res.json();
      // Helpful auto-fallback: if user accidentally tapped "Create New Gmail Sync Account" on 2nd mobile with the same Gmail & password, sign in automatically!
      if (!res.ok && mode === "signup" && data?.error?.message === "EMAIL_EXISTS") {
        endpoint = "accounts:signInWithPassword";
        res = await fetch(`https://identitytoolkit.googleapis.com/v1/${endpoint}?key=${encodeURIComponent(apiKey)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password, returnSecureToken: true }),
        });
        data = await res.json();
        if (res.ok && data.idToken) mode = "login";
      }
      if (!res.ok || !data.idToken) {
        const errMsg = data?.error?.message || "Authentication failed";
        APP.showToast("Gmail Sync error: " + errMsg, true);
        updateFbUI("Auth failed: " + errMsg, true);
        return;
      }
      FB_CFG = { apiKey, dbUrl, email: data.email, idToken: data.idToken, refreshToken: data.refreshToken, localId: data.localId, lastSynced: "" };
      saveFbCfg();
      updateFbUI(`Authenticated as ${data.email}. Verifying Cloud Database sync...`);

      const pulled = await fbPullSnapshot(false, true);
      if (pulled === "PERM_DENIED") return;
      if (!pulled) {
        const pushed = await fbPushSnapshot(false);
        if (pushed) APP.showToast(`Auto Cloud Sync active for ${data.email}!`);
      } else {
        APP.showToast(`Synced all shop data for ${data.email}!`);
      }
    } catch (err) {
      APP.showToast("Network error connecting to Gmail Cloud.", true);
    }
  }

  let _fbDirty = false;
  let _fbPushing = false;
  let _fbPushQueued = false;

  async function fbPushSnapshot(silent = false, keepalive = false) {
    if (!isFbConnected()) return false;
    if (_fbPushing && !keepalive) {
      _fbPushQueued = true;
      return false;
    }
    if (!FB_CFG.idToken && !(await fbRefreshTokenIfNeeded())) return false;
    _fbPushing = true;
    setTopbarCloudState("syncing", "Saving to Cloud...");
    try {
      // Pre-push conflict check: check lightweight ~30-byte remote timestamp first; only download full DB if another mobile pushed newer data
      if (!keepalive) {
        const tsCheck = await fbFetchRemoteTimestamp(!silent);
        if (tsCheck.permDenied) return false;
        if (tsCheck.ok && tsCheck.ts && tsCheck.ts !== FB_CFG.lastSynced) {
          const remoteRes = await fbFetchRemoteRaw(!silent);
          if (remoteRes.permDenied) return false;
          if (remoteRes.ok && isValidRemotePayload(remoteRes.data)) {
            const merged = mergeCloudDB(APP.getDB(), remoteRes.data);
            APP.setDB(merged);
            refreshAllViewsAfterSync();
          }
        }
      }

      const db = APP.getDB();
      APP.migrateUserPasswords(db);
      const ts = typeof APP.nextMonotonicIso === "function" ? APP.nextMonotonicIso() : new Date().toISOString();
      db._local_updated_at = ts;
      delete db._is_seed_untouched;
      const payload = { ...db, _schema_v: 26, _local_updated_at: ts, _cloud_synced_at: ts, _synced_by: FB_CFG.email };
      const bodyStr = JSON.stringify(payload);

      const putRes = await fbAuthedFetch(`/shops/${encodeURIComponent(FB_CFG.localId)}.json`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: bodyStr,
        keepalive: Boolean(keepalive && bodyStr.length < 60000),
      });
      if (putRes.permDenied) {
        reportFbRulesBlocked(putRes.status, !silent);
        return false;
      }
      if (!putRes.ok) throw new Error("HTTP " + putRes.status);

      _fbDirty = false;
      FB_CFG.lastSynced = payload._cloud_synced_at;
      saveFbCfg();
      if (!keepalive && typeof maybeSaveDailyCloudHistory === "function") {
        maybeSaveDailyCloudHistory(payload);
      }
      updateFbUI(`Auto-saved to Cloud at ${new Date(FB_CFG.lastSynced).toLocaleTimeString()} (${FB_CFG.email})`);
      setTopbarCloudState("", "Cloud Synced");
      if (!silent) APP.showToast("All data saved to Gmail Cloud!");
      return true;
    } catch (err) {
      setTopbarCloudState("offline", "Cloud Retry Pending");
      if (!silent) APP.showToast("Gmail Cloud save failed: " + err.message, true);
      return false;
    } finally {
      _fbPushing = false;
      if (_fbPushQueued) {
        _fbPushQueued = false;
        setTimeout(() => fbPushSnapshot(true), 250);
      }
    }
  }

  let _fbPulling = false;
  async function fbPullSnapshot(silent = true, isInitial = false) {
    if (!isFbConnected() || _fbPulling || _fbPushing) return false;
    if (!FB_CFG.idToken && !(await fbRefreshTokenIfNeeded())) return false;
    _fbPulling = true;
    try {
      // On silent background checks, verify ~30-byte _cloud_synced_at first so we never waste mobile data when unchanged
      if (silent && !isInitial && FB_CFG.lastSynced) {
        const tsCheck = await fbFetchRemoteTimestamp(false);
        if (tsCheck.permDenied) return "PERM_DENIED";
        if (tsCheck.ok && (!tsCheck.ts || tsCheck.ts === FB_CFG.lastSynced)) {
          setTopbarCloudState("", "Cloud Synced");
          return true;
        }
      }

      const remoteRes = await fbFetchRemoteRaw(!silent);
      if (remoteRes.permDenied) return "PERM_DENIED";
      if (!remoteRes.ok) return false;

      const data = remoteRes.data;
      if (isValidRemotePayload(data)) {
        const remoteTs = data._cloud_synced_at || data._local_updated_at || "";
        const localBefore = APP.getDB();
        const localWasDemo = isUntouchedDemoDB(localBefore);
        const localTs = localWasDemo ? SEED_TS : (localBefore._local_updated_at || "");
        const hadPendingLocalEdits = _fbDirty && !localWasDemo;

        if (!silent || isInitial || !FB_CFG.lastSynced || (remoteTs && remoteTs !== FB_CFG.lastSynced)) {
          const merged = mergeCloudDB(localBefore, data);
          APP.setDB(merged);
          FB_CFG.lastSynced = remoteTs || new Date().toISOString();
          saveFbCfg();
          refreshAllViewsAfterSync();
          updateFbUI(`Auto-merged from Cloud at ${new Date(FB_CFG.lastSynced).toLocaleTimeString()} (${FB_CFG.email})`);
          setTopbarCloudState("", "Cloud Synced");
          if (!silent) APP.showToast("Latest records merged from Gmail Cloud!");

          // Push back merged state only if this device had real (non-demo) local edits not yet in Cloud
          if (hadPendingLocalEdits || (isInitial && !localWasDemo && localTs && remoteTs && localTs > remoteTs)) {
            setTimeout(() => fbPushSnapshot(true), 200);
          }
        } else {
          setTopbarCloudState("", "Cloud Synced");
        }
        return true;
      }

      // Remote node is completely empty (null) — initialize Cloud from this device
      if (isInitial && data === null) {
        await fbPushSnapshot(silent);
        return true;
      }
      return false;
    } catch (_) {
      if (navigator.onLine === false) setTopbarCloudState("offline", "Offline (Saved Locally)");
      return false;
    } finally {
      _fbPulling = false;
    }
  }

  async function fbCheckAndSyncNow(userInitiated = false) {
    if (!isFbConnected() || _fbPushing || _fbPulling) return;
    // Always pull/merge remote updates first (even if _fbDirty is true!) so 2nd mobile never misses 1st mobile's updates
    const pullRes = await fbPullSnapshot(!userInitiated, false);
    if (pullRes === "PERM_DENIED") return;
    if (_fbDirty) {
      await fbPushSnapshot(!userInitiated);
    }
  }

  if ($("fb-email")) {
    $("fb-email").value = FB_CFG.email || "";
    $("fb-api-key").value = FB_CFG.apiKey || "";
    $("fb-db-url").value = FB_CFG.dbUrl || "";
    updateFbUI(FB_CFG.lastSynced ? `Auto-Sync ON (${FB_CFG.email}) — last synced ${new Date(FB_CFG.lastSynced).toLocaleString()}` : "");
    $("fb-login-btn").addEventListener("click", () => fbAuth("login"));
    $("fb-signup-btn").addEventListener("click", () => fbAuth("signup"));
    $("fb-push-btn").addEventListener("click", () => fbPushSnapshot(false));
    $("fb-pull-btn").addEventListener("click", () => fbPullSnapshot(false, true));
    $("fb-logout-btn").addEventListener("click", () => {
      FB_CFG = { apiKey: FB_CFG.apiKey, dbUrl: FB_CFG.dbUrl, email: "", idToken: "", refreshToken: "", localId: "", lastSynced: "" };
      _fbDirty = false;
      saveFbCfg();
      $("fb-email").value = "";
      $("fb-password").value = "";
      updateFbUI("Disconnected from Gmail Cloud.");
      APP.showToast("Gmail Cloud disconnected.");
    });
  }

  // Hook into core persistDB for automatic zero-click cloud + server saving
  let _syncTimer = null;
  let _fbPushTimer = null;
  window._onNexoraDBPersisted = function () {
    if (SYNC_CFG.autoSync && SYNC_CFG.url) {
      _serverDirty = true;
      clearTimeout(_syncTimer);
      _syncTimer = setTimeout(() => pushSnapshotToServer(true), 600);
    }
    if (isFbConnected()) {
      _fbDirty = true;
      setTopbarCloudState("syncing", "Saving to Cloud...");
      clearTimeout(_fbPushTimer);
      _fbPushTimer = setTimeout(() => fbPushSnapshot(true), 900);
    }
  };

  function flushPendingCloudSync() {
    if (_fbDirty && isFbConnected()) {
      clearTimeout(_fbPushTimer);
      fbPushSnapshot(true, true);
    }
    if (_serverDirty && SYNC_CFG.autoSync && SYNC_CFG.url) {
      clearTimeout(_syncTimer);
      pushSnapshotToServer(true, true);
    }
  }

  window.addEventListener("beforeunload", flushPendingCloudSync);
  window.addEventListener("pagehide", flushPendingCloudSync);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      flushPendingCloudSync();
    } else {
      if (isFbConnected()) fbCheckAndSyncNow(false);
      if (SYNC_CFG.autoSync && SYNC_CFG.url) pollServerForUpdates();
    }
  });
  window.addEventListener("online", () => {
    if (isFbConnected()) fbCheckAndSyncNow(false);
    if (_serverDirty && SYNC_CFG.autoSync && SYNC_CFG.url) pushSnapshotToServer(true);
  });
  window.addEventListener("offline", () => {
    if (isFbConnected()) setTopbarCloudState("offline", "Offline (Saved Locally)");
  });
  window.addEventListener("focus", () => {
    if (isFbConnected()) fbCheckAndSyncNow(false);
  });
  window.addEventListener("pageshow", () => {
    if (isFbConnected()) fbCheckAndSyncNow(false);
  });

  // Fast 4-second lightweight cloud sync loop (~30-byte timestamp check -> instant merge when 1st mobile adds data)
  setInterval(() => {
    if (document.hidden) return;
    if (isFbConnected()) fbCheckAndSyncNow(false);
  }, 4000);

  (async function initAutoCloudSync() {
    if (typeof APP.whenStorageReady === "function") {
      try { await APP.whenStorageReady(); } catch (_) {}
    }
    if (isFbConnected()) {
      await fbPullSnapshot(true, true);
    } else if (SYNC_CFG.autoSync && SYNC_CFG.url) {
      const restored = await pullSnapshotFromServer(true);
      if (!restored) await pushSnapshotToServer(true);
    }
  })();

  // =====================
  // DATE-WISE 30-DAY AUTOMATIC BACKUP & POINT-IN-TIME RESTORE (CLOUD + PC SERVER)
  // =====================
  const HISTORY_LAST_SAVED_KEY = "nexora_pos_last_daily_hist_v30";
  let _historyCacheMap = {};

  function getLocalDateKey(d = new Date()) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  async function fbSaveHistoryKey(dateKey, payload) {
    if (!isFbConnected()) return false;
    try {
      const r = await fbAuthedFetch(
        `/shop_history/${encodeURIComponent(FB_CFG.localId)}/${encodeURIComponent(dateKey)}.json`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...payload, _history_date: dateKey, _history_saved_at: new Date().toISOString() }),
        }
      );
      return r.ok;
    } catch (_) {
      return false;
    }
  }

  async function fbPruneOldHistory(maxDays = 30) {
    if (!isFbConnected()) return;
    try {
      const r = await fbAuthedFetch(`/shop_history/${encodeURIComponent(FB_CFG.localId)}.json?shallow=true`);
      if (!r.ok || !r.data || typeof r.data !== "object") return;
      const allKeys = Object.keys(r.data).sort().reverse();
      const daily = allKeys.filter((k) => !k.includes("_"));
      const safety = allKeys.filter((k) => k.includes("_"));
      const toDelete = [...daily.slice(maxDays), ...safety.slice(5)];
      for (const oldKey of toDelete) {
        await fbAuthedFetch(
          `/shop_history/${encodeURIComponent(FB_CFG.localId)}/${encodeURIComponent(oldKey)}.json`,
          { method: "DELETE" }
        ).catch(() => {});
      }
    } catch (_) {}
  }

  async function maybeSaveDailyCloudHistory(payload, force = false) {
    if (!isFbConnected()) return false;
    const todayKey = getLocalDateKey();
    const nowMs = Date.now();
    try {
      const meta = JSON.parse(localStorage.getItem(HISTORY_LAST_SAVED_KEY) || "{}");
      if (!force && meta.date === todayKey && nowMs - (meta.ts || 0) < 15 * 60 * 1000) {
        return false;
      }
    } catch (_) {}
    const ok = await fbSaveHistoryKey(todayKey, payload);
    if (ok) {
      try { localStorage.setItem(HISTORY_LAST_SAVED_KEY, JSON.stringify({ date: todayKey, ts: nowMs })); } catch (_) {}
      fbPruneOldHistory(30);
    }
    return ok;
  }

  async function saveCheckpointNow(customKey = null, silent = false) {
    const key = customKey || getLocalDateKey();
    const db = APP.getDB();
    APP.migrateUserPasswords(db);
    const payload = { ...db, _schema_v: 26, _local_updated_at: db._local_updated_at || new Date().toISOString() };
    const savedPlaces = [];

    if (isFbConnected()) {
      const ok = await fbSaveHistoryKey(key, payload);
      if (ok) savedPlaces.push("Cloud");
    }
    const base = (SYNC_CFG.url || "").trim().replace(/\/+$/, "");
    if (base) {
      try {
        const res = await fetch(`${base}/api/sync/history/${encodeURIComponent(key)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (res.ok) savedPlaces.push("PC");
      } catch (_) {}
    }

    if (!silent) {
      if (savedPlaces.length) {
        APP.showToast(`Date backup (${key}) saved to ${savedPlaces.join(" + ")}!`);
        refreshHistoryDateList();
      } else {
        APP.showToast("Sign in to Gmail Cloud or connect PC Server to save dated backups.", true);
      }
    }
    return savedPlaces.length > 0;
  }

  async function refreshHistoryDateList() {
    const sel = $("history-date-select");
    const statusEl = $("history-status-msg");
    if (!sel) return;

    const map = {};
    if (isFbConnected()) {
      try {
        const r = await fbAuthedFetch(`/shop_history/${encodeURIComponent(FB_CFG.localId)}.json?shallow=true`);
        if (r.ok && r.data && typeof r.data === "object") {
          Object.keys(r.data).forEach((k) => {
            if (!map[k]) map[k] = { date: k, cloud: false, pc: false };
            map[k].cloud = true;
          });
        }
      } catch (_) {}
    }

    const base = (SYNC_CFG.url || "").trim().replace(/\/+$/, "");
    if (base) {
      try {
        const res = await fetch(`${base}/api/sync/history`, { cache: "no-store" });
        if (res.ok) {
          const d = await res.json();
          (d.dates || []).forEach((item) => {
            const k = item.date;
            if (!map[k]) map[k] = { date: k, cloud: false, pc: false };
            map[k].pc = true;
            map[k].products = item.products;
            map[k].sales = item.sales;
          });
        }
      } catch (_) {}
    }

    _historyCacheMap = map;
    const keys = Object.keys(map).sort().reverse();
    const todayKey = getLocalDateKey();

    if (!keys.length) {
      sel.innerHTML = `<option value="">No dated backups yet — click Save Today's Checkpoint</option>`;
      if (statusEl) statusEl.textContent = "Aaj ka pehla daily backup abhi save hone wala hai (ya 'Save Today's Checkpoint' dabayein).";
      return;
    }

    sel.innerHTML = keys.map((k) => {
      const info = map[k];
      const where = [info.cloud ? "Cloud" : "", info.pc ? "PC" : ""].filter(Boolean).join(" + ");
      const tag = k === todayKey ? " (Today)" : (k.includes("_before-restore") ? " (Safety Backup)" : "");
      const extra = info.sales != null ? ` — ${info.products} items, ${info.sales} receipts` : "";
      return `<option value="${k}">${k}${tag} [${where}]${extra}</option>`;
    }).join("");

    if (statusEl) {
      statusEl.textContent = `${keys.length} saved date backup(s) available (up to 30 days kept automatically).`;
    }
  }

  async function fetchHistoryPayload(dateKey) {
    const info = _historyCacheMap[dateKey] || {};
    if (isFbConnected() && (info.cloud || !info.pc)) {
      try {
        const r = await fbAuthedFetch(`/shop_history/${encodeURIComponent(FB_CFG.localId)}/${encodeURIComponent(dateKey)}.json`);
        if (r.ok && isValidRemotePayload(r.data)) {
          r.data.products = toCleanArray(r.data.products);
          return { data: r.data, source: "Cloud" };
        }
      } catch (_) {}
    }

    const base = (SYNC_CFG.url || "").trim().replace(/\/+$/, "");
    if (base) {
      try {
        const res = await fetch(`${base}/api/sync/history/${encodeURIComponent(dateKey)}`, { cache: "no-store" });
        if (res.ok) {
          const data = await res.json();
          if (isValidRemotePayload(data)) return { data, source: "PC Server" };
        }
      } catch (_) {}
    }
    return null;
  }

  async function restoreFromSelectedDate() {
    const sel = $("history-date-select");
    const dateKey = sel?.value;
    if (!dateKey) {
      APP.showToast("Select a saved backup date first.", true);
      return;
    }
    const statusEl = $("history-status-msg");
    if (statusEl) statusEl.textContent = `Loading backup for ${dateKey}...`;

    const fetched = await fetchHistoryPayload(dateKey);
    if (!fetched || !fetched.data) {
      APP.showToast(`Could not load backup for ${dateKey}.`, true);
      if (statusEl) statusEl.textContent = `Backup for ${dateKey} could not be loaded.`;
      return;
    }

    const snap = fetched.data;
    const prodCount = toCleanArray(snap.products).length;
    const saleCount = toCleanArray(snap.sales).length;
    const ok = window.confirm(
      `Restore 100% data from ${dateKey} (${fetched.source})?\n\n` +
      `• Medicines/Products: ${prodCount}\n` +
      `• Receipts/Sales: ${saleCount}\n\n` +
      `A safety backup of your current data will be saved automatically before restoring.`
    );
    if (!ok) {
      if (statusEl) statusEl.textContent = "Restore cancelled.";
      return;
    }

    await saveCheckpointNow(`${getLocalDateKey()}_before-restore`, true);

    const ts = typeof APP.nextMonotonicIso === "function" ? APP.nextMonotonicIso() : new Date().toISOString();
    snap._local_updated_at = ts;
    delete snap._is_seed_untouched;
    APP.setDB(snap);
    refreshAllViewsAfterSync();

    if (isFbConnected()) {
      const payload = { ...APP.getDB(), _schema_v: 26, _local_updated_at: ts, _cloud_synced_at: ts, _synced_by: FB_CFG.email };
      try {
        const r = await fbAuthedFetch(`/shops/${encodeURIComponent(FB_CFG.localId)}.json`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (r.ok) {
          FB_CFG.lastSynced = ts;
          _fbDirty = false;
          saveFbCfg();
        }
      } catch (_) {}
    }
    if (SYNC_CFG.autoSync && SYNC_CFG.url) {
      pushSnapshotToServer(true);
    }

    if (statusEl) statusEl.textContent = `Restored 100% data from ${dateKey} (${fetched.source}) — ${prodCount} products, ${saleCount} receipts.`;
    APP.showToast(`Data restored to ${dateKey} successfully!`);
    refreshHistoryDateList();
  }

  async function permanentDeleteSelectedDate() {
    const sel = $("history-date-select");
    const dateKey = sel?.value;
    if (!dateKey) {
      APP.showToast("Select a saved backup date first.", true);
      return;
    }
    const ok = window.confirm(
      `PERMISSION REQUIRED — PERMANENT DELETE\n\nAre you sure you want to PERMANENTLY delete the backup for "${dateKey}" from Cloud & PC?\n\nThis date backup cannot be recovered once deleted.`
    );
    if (!ok) return;

    const deletedFrom = [];
    if (isFbConnected()) {
      try {
        const r = await fbAuthedFetch(
          `/shop_history/${encodeURIComponent(FB_CFG.localId)}/${encodeURIComponent(dateKey)}.json`,
          { method: "DELETE" }
        );
        if (r.ok) deletedFrom.push("Cloud");
      } catch (_) {}
    }

    const base = (SYNC_CFG.url || "").trim().replace(/\/+$/, "");
    if (base) {
      try {
        const res = await fetch(`${base}/api/sync/history/${encodeURIComponent(dateKey)}`, { method: "DELETE" });
        if (res.ok) deletedFrom.push("PC");
      } catch (_) {}
    }

    if (deletedFrom.length) {
      APP.showToast(`Permanently deleted backup (${dateKey}) from ${deletedFrom.join(" + ")}!`);
      refreshHistoryDateList();
    } else {
      APP.showToast(`Could not delete backup for ${dateKey}.`, true);
    }
  }

  if ($("history-restore-btn")) {
    $("history-restore-btn").addEventListener("click", restoreFromSelectedDate);
  }
  if ($("history-perm-del-btn")) {
    $("history-perm-del-btn").addEventListener("click", permanentDeleteSelectedDate);
  }
  if ($("history-save-now-btn")) {
    $("history-save-now-btn").addEventListener("click", () => saveCheckpointNow(null, false));
  }
  if ($("history-refresh-btn")) {
    $("history-refresh-btn").addEventListener("click", refreshHistoryDateList);
  }

  setTimeout(() => refreshHistoryDateList(), 2000);

  APP.recalcTotals();
})();
