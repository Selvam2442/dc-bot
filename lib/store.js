'use strict';

const fs = require('fs');
const path = require('path');
const { get, put } = require('@vercel/blob');

const BLOB_ORDERS_KEY = 'state/orders.json';
const BLOB_STATUS_KEY = 'state/status.json';
const SHOWCASE_CHANNEL_ID = (process.env.SHOWCASE_CHANNEL_ID || '1585766657836585040').trim();

let blobBlockedUntil = 0;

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

async function readBlobJson(pathname) {
  if (!process.env.BLOB_READ_WRITE_TOKEN || Date.now() < blobBlockedUntil) {
    return null;
  }
  try {
    const res = await get(pathname, { access: 'private', useCache: true });
    if (!res || res.statusCode !== 200 || !res.stream) {
      return null;
    }
    const text = await new Response(res.stream).text();
    if (!text.trim()) return null;
    return JSON.parse(text);
  } catch (err) {
    const msg = String(err.message || '').toLowerCase();
    if (msg.includes('403') || msg.includes('suspended') || msg.includes('limits-exceeded')) {
      blobBlockedUntil = Date.now() + 5 * 60 * 1000;
    }
    console.warn(`[Blob] Failed to read ${pathname}:`, err.message);
    return null;
  }
}

async function writeBlobJson(pathname, data) {
  if (!process.env.BLOB_READ_WRITE_TOKEN || Date.now() < blobBlockedUntil) return false;
  await put(pathname, JSON.stringify(data, null, 2), {
    access: 'private',
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: 'application/json',
  });
  return true;
}

function cleanBackticks(value) {
  return String(value || '')
    .replace(/^`+|`+$/g, '')
    .trim();
}

function parseShowcaseMessage(msg) {
  if (!msg || !Array.isArray(msg.embeds) || msg.embeds.length === 0) return null;
  const embed = msg.embeds[0];
  if (!embed || !embed.title || !Array.isArray(embed.fields)) return null;

  const fields = {};
  for (const f of embed.fields) {
    if (f && f.name) fields[String(f.name).toLowerCase().trim()] = String(f.value || '');
  }

  const orderId = cleanBackticks(fields['order id']);
  if (!orderId || !/^AS-\d+$/i.test(orderId)) return null;

  const title = String(embed.title).replace(/^🖼️\s*/, '').trim();
  const size = cleanBackticks(fields['map size']) || 'Custom';
  const style = cleanBackticks(fields['style']) || 'Custom';
  const deliveryFormat = cleanBackticks(fields['delivery']) || 'Custom';
  const notes = String(fields['notes'] || '').trim();
  const clientRaw = String(fields['client'] || '').trim();

  let buyerId = 'external';
  let displayName = clientRaw.replace(/\*\*/g, '').trim() || 'Client';
  let username = displayName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'client';

  const mentionMatch = clientRaw.match(/<@!?(\d+)>/);
  const handleMatch = clientRaw.match(/@([a-zA-Z0-9._-]+)/);
  if (mentionMatch) buyerId = mentionMatch[1];
  if (handleMatch) {
    username = handleMatch[1];
    if (mentionMatch) displayName = handleMatch[1];
  }

  const avatarUrl =
    (embed.thumbnail && (embed.thumbnail.proxy_url || embed.thumbnail.url)) ||
    'https://cdn.discordapp.com/embed/avatars/1.png';
  const imageUrl = (embed.image && (embed.image.proxy_url || embed.image.url)) || '';

  return {
    orderId: orderId.toUpperCase(),
    title,
    size,
    style,
    deliveryFormat,
    imageUrl,
    notes,
    completedAt: embed.timestamp || msg.timestamp || new Date().toISOString(),
    buyer: {
      id: buyerId,
      username,
      displayName,
      avatarUrl,
    },
  };
}

async function loadOrdersFromDiscordShowcase() {
  const token = (process.env.DISCORD_TOKEN || '').trim();
  if (!token || !SHOWCASE_CHANNEL_ID) return null;

  try {
    const resp = await fetch(
      `https://discord.com/api/v10/channels/${SHOWCASE_CHANNEL_ID}/messages?limit=50`,
      {
        headers: { Authorization: `Bot ${token}` },
      }
    );
    if (!resp.ok) {
      console.warn(`[Discord Fallback] Failed to read #showcase: HTTP ${resp.status}`);
      return null;
    }
    const messages = await resp.json();
    if (!Array.isArray(messages)) return null;

    const orders = [];
    for (const msg of messages) {
      const parsed = parseShowcaseMessage(msg);
      if (parsed) orders.push(parsed);
    }
    return {
      totalOrders: orders.length,
      orders,
    };
  } catch (err) {
    console.warn('[Discord Fallback] Error reading #showcase:', err.message);
    return null;
  }
}

async function loadOrdersState() {
  const blobData = await readBlobJson(BLOB_ORDERS_KEY);
  if (blobData && Array.isArray(blobData.orders)) {
    return {
      totalOrders: Number(blobData.totalOrders) || blobData.orders.length,
      orders: blobData.orders,
    };
  }

  // Fallback directly to live Discord #showcase embeds when Blob is suspended
  const discordData = await loadOrdersFromDiscordShowcase();
  if (discordData) {
    return discordData;
  }

  const localFallback = readLocalJson('orders.json', { totalOrders: 0, orders: [] });
  return {
    totalOrders: Number(localFallback && localFallback.totalOrders) || 0,
    orders: Array.isArray(localFallback && localFallback.orders) ? localFallback.orders : [],
  };
}

async function loadBotStatus() {
  const status = await readBlobJson(BLOB_STATUS_KEY);
  if (status) {
    return {
      botOnline: Boolean(status.botOnline),
      updatedAt: status.updatedAt || null,
      tag: status.tag || null,
      source: 'blob',
    };
  }

  // Fallback: verify bot account via Discord REST API when Blob is suspended
  const token = (process.env.DISCORD_TOKEN || '').trim();
  if (token) {
    try {
      const resp = await fetch('https://discord.com/api/v10/users/@me', {
        headers: { Authorization: `Bot ${token}` },
      });
      if (resp.ok) {
        const me = await resp.json();
        return {
          botOnline: true,
          updatedAt: new Date().toISOString(),
          tag: me.username || null,
          source: 'discord-api',
        };
      }
    } catch {
      // Ignore
    }
  }

  return { botOnline: false, updatedAt: null, tag: null, source: 'none' };
}

module.exports = {
  BLOB_ORDERS_KEY,
  BLOB_STATUS_KEY,
  readBlobJson,
  writeBlobJson,
  loadOrdersState,
  loadBotStatus,
};
