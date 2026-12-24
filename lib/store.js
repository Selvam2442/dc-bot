'use strict';

const fs = require('fs');
const path = require('path');
const { get, put } = require('@vercel/blob');

const BLOB_ORDERS_KEY = 'state/orders.json';
const BLOB_STATUS_KEY = 'state/status.json';

function readLocalJson(relPath, fallback) {
  try {
    const full = path.join(__dirname, '..', relPath);
    if (!fs.existsSync(full)) return fallback;
    const raw = fs.readFileSync(full, 'utf8');
    return raw.trim() ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

async function readBlobJson(pathname, fallback) {
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return fallback;
  }
  try {
    const res = await get(pathname, { access: 'private', useCache: false });
    if (!res || res.statusCode !== 200 || !res.stream) {
      return fallback;
    }
    const text = await new Response(res.stream).text();
    if (!text.trim()) return fallback;
    return JSON.parse(text);
  } catch (err) {
    console.warn(`[Blob] Failed to read ${pathname}:`, err.message);
    return fallback;
  }
}

async function writeBlobJson(pathname, data) {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return false;
  await put(pathname, JSON.stringify(data, null, 2), {
    access: 'private',
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: 'application/json',
  });
  return true;
}

async function loadOrdersState() {
  const localFallback = readLocalJson('orders.json', { totalOrders: 0, orders: [] });
  const data = await readBlobJson(BLOB_ORDERS_KEY, localFallback);
  return {
    totalOrders: Number(data && data.totalOrders) || 0,
    orders: Array.isArray(data && data.orders) ? data.orders : [],
  };
}

async function loadBotStatus() {
  const status = await readBlobJson(BLOB_STATUS_KEY, null);
  if (!status || !status.updatedAt) {
    return { botOnline: false, updatedAt: null, tag: null };
  }
  const ageMs = Date.now() - Date.parse(status.updatedAt);
  const fresh = Number.isFinite(ageMs) && ageMs >= 0 && ageMs < 180000;
  return {
    botOnline: Boolean(status.botOnline) && fresh,
    updatedAt: status.updatedAt,
    tag: status.tag || null,
  };
}

module.exports = {
  BLOB_ORDERS_KEY,
  BLOB_STATUS_KEY,
  readBlobJson,
  writeBlobJson,
  loadOrdersState,
  loadBotStatus,
};
