'use strict';

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const { del, get, put } = require('@vercel/blob');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Client,
  EmbedBuilder,
  Events,
  FileUploadBuilder,
  GatewayIntentBits,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  REST,
  Routes,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');

// ---------------------------------------------------------------------------
// Configuration & Constants
// ---------------------------------------------------------------------------
const ROOT_DIR = __dirname;
const SEED_CONFIG_PATH = path.join(ROOT_DIR, 'seed', 'config.json');
const SEED_ORDERS_PATH = path.join(ROOT_DIR, 'seed', 'orders.json');
const AVATAR_PATH = path.join(ROOT_DIR, 'assets', 'bot-avatar.png');

const BLOB_CONFIG_KEY = 'state/config.json';
const BLOB_ORDERS_KEY = 'state/orders.json';
const BLOB_STATUS_KEY = 'state/status.json';

const DISCORD_TOKEN = (process.env.DISCORD_TOKEN || '').trim();
const CLIENT_ID = (process.env.CLIENT_ID || '').trim();
const GUILD_ID = (process.env.GUILD_ID || '').trim();
const OWNER_ID = (process.env.OWNER_ID || '').trim();
const SHOP_NAME = (process.env.SHOP_NAME || 'Artist Selvam').trim();
const WEBSITE_URL = (process.env.WEBSITE_URL || 'https://selvam-map-arts.vercel.app').trim().replace(/\/+$/, '');
const TARGET_BOT_NAME = "selvam's slave";
const PREMIUM_STYLE_VERSION = 7;
const FIXED_DELIVERY_FORMAT = 'In-game (Locked Map Copy)';
const FIXED_MAP_SIZE = '1x1';

const HAS_BLOB = Boolean(process.env.BLOB_READ_WRITE_TOKEN);

const COLORS = {
  red: 0xe50914,
  darkRed: 0x991b1b,
  green: 0x22c55e,
  blue: 0x3b82f6,
  gold: 0xf59e0b,
  gray: 0x4b5563,
};

const DEFAULT_CONFIG = {
  setupCompleted: false,
  setupGuildId: null,
  avatarApplied: false,
  styleVersion: 1,
  ticketCounter: 0,
  roles: {
    adminRoleId: null,
    customerRoleId: null,
    vipRoleId: null,
  },
  channels: {
    welcomeId: null,
    rulesId: null,
    pricingId: null,
    showcaseId: null,
    generalId: null,
    orderHereId: null,
    activeOrdersCategoryId: null,
    orderLogsId: null,
    voiceCategoryId: null,
    generalVcId: null,
    privateVcId: null,
    createVcId: null,
    uploadImagesId: null,
  },
};

const DEFAULT_ORDERS = {
  totalOrders: 0,
  orders: [],
};

// ---------------------------------------------------------------------------
// Seed + Vercel Blob Persistence Helpers
// ---------------------------------------------------------------------------
function readSeedJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return JSON.parse(JSON.stringify(fallback));
    const raw = fs.readFileSync(filePath, 'utf8');
    return raw.trim() ? JSON.parse(raw) : JSON.parse(JSON.stringify(fallback));
  } catch (err) {
    console.warn(`[Seed] Failed to read ${path.basename(filePath)}:`, err.message);
    return JSON.parse(JSON.stringify(fallback));
  }
}

let blobBlockedUntil = 0;

function isBlobAvailable() {
  return HAS_BLOB && Date.now() >= blobBlockedUntil;
}

function markBlobError(err) {
  const msg = String((err && err.message) || err || '').toLowerCase();
  if (msg.includes('suspended') || msg.includes('403') || msg.includes('limits-exceeded')) {
    if (blobBlockedUntil <= Date.now()) {
      console.warn('[Blob] Store suspended/403 detected — enabling 1-hour circuit breaker (zero retry lag).');
    }
    blobBlockedUntil = Date.now() + 60 * 60 * 1000;
  }
}

async function readBlobJson(key) {
  if (!isBlobAvailable()) return null;
  try {
    const res = await get(key, { access: 'private', useCache: true });
    if (!res || res.statusCode !== 200 || !res.stream) return null;
    const text = await new Response(res.stream).text();
    if (!text.trim()) return null;
    return JSON.parse(text);
  } catch (err) {
    markBlobError(err);
    console.warn(`[Blob] Failed to read ${key}:`, err.message);
    return null;
  }
}

async function writeBlobJson(key, data) {
  if (!isBlobAvailable()) return;
  try {
    await put(key, JSON.stringify(data, null, 2), {
      access: 'private',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: 'application/json',
    });
  } catch (err) {
    markBlobError(err);
    throw err;
  }
}

let memoryConfig = null;
let memoryOrders = null;

function mergeConfig(raw) {
  const base = raw && typeof raw === 'object' ? raw : {};
  return {
    ...DEFAULT_CONFIG,
    ...base,
    roles: { ...DEFAULT_CONFIG.roles, ...(base.roles || {}) },
    channels: { ...DEFAULT_CONFIG.channels, ...(base.channels || {}) },
  };
}

function mergeOrders(raw) {
  const base = raw && typeof raw === 'object' ? raw : {};
  const orders = Array.isArray(base.orders) ? base.orders : [];
  return {
    totalOrders: Number(base.totalOrders) || orders.length,
    nextOrderNumber: Number(base.nextOrderNumber) || 0,
    orders,
  };
}

async function loadConfig() {
  if (memoryConfig) return memoryConfig;
  if (HAS_BLOB) {
    const remote = await readBlobJson(BLOB_CONFIG_KEY);
    if (remote) {
      memoryConfig = mergeConfig(remote);
      return memoryConfig;
    }
  }
  memoryConfig = mergeConfig(readSeedJson(SEED_CONFIG_PATH, DEFAULT_CONFIG));
  return memoryConfig;
}

async function saveConfig(config) {
  memoryConfig = mergeConfig(config);
  if (HAS_BLOB) {
    try {
      await writeBlobJson(BLOB_CONFIG_KEY, memoryConfig);
    } catch (err) {
      console.warn('[Blob] Could not save config.json (keeping in memory):', err.message);
    }
  }
}

async function loadOrders() {
  if (memoryOrders) return memoryOrders;
  if (HAS_BLOB) {
    const remote = await readBlobJson(BLOB_ORDERS_KEY);
    if (remote) {
      memoryOrders = mergeOrders(remote);
      return memoryOrders;
    }
  }
  memoryOrders = mergeOrders(readSeedJson(SEED_ORDERS_PATH, DEFAULT_ORDERS));
  return memoryOrders;
}

async function saveOrders(ordersData) {
  memoryOrders = mergeOrders(ordersData);
  if (HAS_BLOB) {
    try {
      await writeBlobJson(BLOB_ORDERS_KEY, memoryOrders);
    } catch (err) {
      console.warn('[Blob] Could not save orders.json (keeping in memory):', err.message);
    }
  }
}

async function writeHeartbeat(online) {
  if (!HAS_BLOB) return;
  try {
    await writeBlobJson(BLOB_STATUS_KEY, {
      botOnline: Boolean(online),
      updatedAt: new Date().toISOString(),
      tag: client.user ? client.user.tag : null,
    });
  } catch (err) {
    console.warn('[Heartbeat] Failed to write status.json:', err.message);
  }
}

// ---------------------------------------------------------------------------
// Utility Helpers
// ---------------------------------------------------------------------------
function isHttpUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function extractFirstUrl(text) {
  if (!text) return null;
  const match = text.match(/https?:\/\/[^\s<>()]+/i);
  return match && isHttpUrl(match[0]) ? match[0] : null;
}

function sanitizeTopicField(value, maxLen = 120) {
  return String(value || 'Not specified')
    .replace(/\|/g, '/')
    .replace(/\r?\n/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function parseTicketTopic(topic) {
  const result = { buyerId: null, ign: '', size: FIXED_MAP_SIZE, style: 'Custom', format: FIXED_DELIVERY_FORMAT, ticket: null };
  if (!topic || typeof topic !== 'string') return result;

  for (const part of topic.split('|').map((p) => p.trim())) {
    const idx = part.indexOf(':');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim().toLowerCase();
    const val = part.slice(idx + 1).trim();
    if (key === 'buyerid' && /^\d{15,22}$/.test(val)) result.buyerId = val;
    else if (key === 'ign' && val) result.ign = val;
    else if (key === 'size' && val) result.size = val;
    else if (key === 'style' && val) result.style = val;
    else if (key === 'format' && val) result.format = val;
    else if (key === 'ticket' && val) result.ticket = val;
  }

  if (!result.buyerId) {
    const match = topic.match(/buyerId:(\d{15,22})/i);
    if (match) result.buyerId = match[1];
  }
  return result;
}

function formatOrderId(num) {
  return `AS-${String(num).padStart(4, '0')}`;
}

function sanitizeChannelSlug(name) {
  return (
    String(name || 'client')
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 24) || 'client'
  );
}

function isOwner(userId) {
  return Boolean(OWNER_ID) && userId === OWNER_ID;
}

function isAdminMember(member, userId, config) {
  if (isOwner(userId)) return true;
  if (!member) return false;
  if (member.permissions && member.permissions.has(PermissionFlagsBits.Administrator)) return true;
  if (config.roles.adminRoleId && member.roles && member.roles.cache) {
    return member.roles.cache.has(config.roles.adminRoleId);
  }
  return false;
}

function getBuyerSnapshot(user, fallbackId = null) {
  if (!user) {
    return {
      id: fallbackId || 'unknown',
      username: 'unknown',
      displayName: 'Customer',
      avatarUrl: 'https://cdn.discordapp.com/embed/avatars/0.png',
    };
  }
  return {
    id: user.id,
    username: user.username || 'unknown',
    displayName: user.globalName || user.displayName || user.username || 'Customer',
    avatarUrl:
      typeof user.displayAvatarURL === 'function'
        ? user.displayAvatarURL({ extension: 'png', size: 128 })
        : 'https://cdn.discordapp.com/embed/avatars/0.png',
  };
}

async function resolveTextChannel(guild, channelId, fallbackName) {
  if (!guild) return null;
  if (channelId) {
    const cached = guild.channels.cache.get(channelId);
    if (cached && cached.isTextBased()) return cached;
    try {
      const fetched = await guild.channels.fetch(channelId);
      if (fetched && fetched.isTextBased()) return fetched;
    } catch {
      // Fall through
    }
  }
  if (fallbackName) {
    const target = fallbackName.toLowerCase();
    return (
      guild.channels.cache.find(
        (ch) => ch.isTextBased() && ch.name.toLowerCase().includes(target)
      ) || null
    );
  }
  return null;
}

async function logToOrderLogs(guild, config, embed) {
  try {
    const logsChannel = await resolveTextChannel(guild, config.channels.orderLogsId, 'order-logs');
    if (logsChannel) await logsChannel.send({ embeds: [embed] });
  } catch (err) {
    console.warn('[Logs] Could not send to #order-logs:', err.message);
  }
}

function buildTicketActionRow({ claimDisabled = false, claimedBy = null } = {}) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('ticket_complete')
      .setLabel('Mark Complete & Showcase')
      .setStyle(ButtonStyle.Success)
      .setEmoji('✅'),
    new ButtonBuilder()
      .setCustomId('ticket_attach_image')
      .setLabel('Attach Image')
      .setStyle(ButtonStyle.Secondary)
      .setEmoji('📎'),
    new ButtonBuilder()
      .setCustomId('ticket_claim')
      .setLabel(claimedBy ? `Claimed by ${claimedBy.slice(0, 20)}` : 'Claim Ticket')
      .setStyle(ButtonStyle.Primary)
      .setEmoji('🙋')
      .setDisabled(claimDisabled),
    new ButtonBuilder()
      .setCustomId('ticket_close')
      .setLabel('Close Ticket')
      .setStyle(ButtonStyle.Danger)
      .setEmoji('🔒')
  );
}

async function persistAttachmentToBlob(attachment, prefix = 'showcase-images') {
  if (!attachment || !attachment.url) throw new Error('No image attachment received.');
  const contentType = attachment.contentType || 'image/png';
  if (!contentType.startsWith('image/')) {
    throw new Error('Please upload an image file (PNG, JPG, WebP, or GIF).');
  }
  const resp = await fetch(attachment.url);
  if (!resp.ok) {
    throw new Error(`Failed to download uploaded image (HTTP ${resp.status}).`);
  }
  const buffer = Buffer.from(await resp.arrayBuffer());
  const rawExt = path.extname(attachment.name || '').toLowerCase().replace(/[^.a-z0-9]/g, '');
  const ext = ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(rawExt) ? rawExt : '.png';
  const key = `${prefix}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`;

  if (!isBlobAvailable()) {
    return { imageUrl: attachment.url, imageBlobKey: null };
  }

  try {
    await put(key, buffer, {
      access: 'private',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType,
    });

    const baseUrl = WEBSITE_URL.replace(/\/$/, '');
    return {
      imageUrl: `${baseUrl}/api/image?key=${encodeURIComponent(key)}`,
      imageBlobKey: key,
    };
  } catch (err) {
    markBlobError(err);
    console.warn('[Blob] Upload failed, falling back to Discord attachment URL:', err.message);
    return { imageUrl: attachment.url, imageBlobKey: null };
  }
}

function buildExternalBuyerSnapshot(name) {
  const cleanName = String(name || 'Client').trim().slice(0, 64) || 'Client';
  const slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'client';
  return {
    id: 'external',
    username: slug,
    displayName: cleanName,
    avatarUrl: 'https://cdn.discordapp.com/embed/avatars/1.png',
  };
}

async function recordCompletedOrder({
  guild,
  config,
  buyerUser,
  buyerName,
  buyerFallbackId,
  title,
  size,
  style,
  deliveryFormat,
  imageUrl,
  imageBlobKey,
  notes,
  staffUser,
}) {
  const ordersData = await loadOrders();
  const maxExisting = ordersData.orders.reduce((max, o) => {
    const m = String(o.orderId || '').match(/(\d+)$/);
    return m ? Math.max(max, Number(m[1])) : max;
  }, 0);
  const nextNumber = Math.max(maxExisting, Number(ordersData.nextOrderNumber) || 0, ordersData.totalOrders) + 1;
  const orderId = formatOrderId(nextNumber);
  const completedAt = new Date().toISOString();
  const buyer = buyerUser
    ? getBuyerSnapshot(buyerUser, buyerFallbackId)
    : buyerName
      ? buildExternalBuyerSnapshot(buyerName)
      : getBuyerSnapshot(null, buyerFallbackId);

  const isDiscordBuyer = /^\d{15,22}$/.test(buyer.id);

  const newOrder = {
    orderId,
    title: String(title).trim(),
    size: String(size || 'Custom').trim(),
    style: String(style || 'Custom').trim(),
    deliveryFormat: String(deliveryFormat || 'Custom').trim(),
    imageUrl: String(imageUrl).trim(),
    imageBlobKey: imageBlobKey || null,
    notes: notes ? String(notes).trim() : '',
    completedAt,
    buyer,
  };

  ordersData.orders.unshift(newOrder);
  ordersData.totalOrders = ordersData.orders.length;
  ordersData.nextOrderNumber = nextNumber;
  await saveOrders(ordersData);

  if (guild && config.roles.vipRoleId && isDiscordBuyer) {
    try {
      const buyerMember = await guild.members.fetch(buyer.id);
      if (buyerMember && !buyerMember.roles.cache.has(config.roles.vipRoleId)) {
        await buyerMember.roles.add(config.roles.vipRoleId, `Completed order ${orderId}`);
      }
    } catch (err) {
      console.warn(`[VIP Role] Could not assign VIP Client role:`, err.message);
    }
  }

  const buyerLabel = isDiscordBuyer ? `<@${buyer.id}> (\`@${buyer.username}\`)` : `**${buyer.displayName}**`;
  const showcaseEmbed = new EmbedBuilder()
    .setColor(COLORS.red)
    .setTitle(`🖼️ ${newOrder.title}`)
    .setDescription(`Another custom Minecraft map art piece completed for ${buyerLabel}!`)
    .addFields(
      { name: 'Order ID', value: `\`${newOrder.orderId}\``, inline: true },
      { name: 'Map Size', value: `\`${newOrder.size}\``, inline: true },
      { name: 'Style', value: `\`${newOrder.style}\``, inline: true },
      { name: 'Delivery', value: `\`${newOrder.deliveryFormat}\``, inline: true },
      { name: 'Client', value: buyerLabel, inline: true },
      { name: 'Total Orders', value: `\`#${ordersData.totalOrders}\``, inline: true }
    )
    .setImage(newOrder.imageUrl)
    .setThumbnail(buyer.avatarUrl)
    .setFooter({ text: `${SHOP_NAME} • Verified Completed Commission` })
    .setTimestamp(new Date(completedAt));

  if (newOrder.notes) {
    showcaseEmbed.addFields({ name: 'Notes', value: newOrder.notes.slice(0, 1024) });
  }

  const showcaseChannel = await resolveTextChannel(guild, config.channels.showcaseId, 'showcase');
  if (showcaseChannel) {
    await showcaseChannel
      .send({
        content: isDiscordBuyer ? `🎉 Completed commission for <@${buyer.id}>!` : undefined,
        embeds: [showcaseEmbed],
      })
      .catch((err) => console.error('[Showcase] Failed to post:', err.message));
  }

  const logEmbed = new EmbedBuilder()
    .setColor(COLORS.green)
    .setTitle(`✅ Order Completed • ${newOrder.orderId}`)
    .addFields(
      { name: 'Artwork', value: newOrder.title, inline: true },
      { name: 'Size / Style', value: `${newOrder.size} • ${newOrder.style}`, inline: true },
      { name: 'Delivery', value: newOrder.deliveryFormat, inline: true },
      { name: 'Buyer', value: buyerLabel, inline: true },
      {
        name: 'Completed By',
        value: staffUser ? `<@${staffUser.id}> (\`@${staffUser.username}\`)` : 'System',
        inline: true,
      },
      { name: 'Total Orders', value: `\`${ordersData.totalOrders}\``, inline: true }
    )
    .setThumbnail(newOrder.imageUrl)
    .setFooter({ text: `${SHOP_NAME} • Live Showcase Updated` })
    .setTimestamp();

  await logToOrderLogs(guild, config, logEmbed);

  return { order: newOrder, totalOrders: ordersData.totalOrders };
}

// ---------------------------------------------------------------------------
// Slash Command Definitions
// ---------------------------------------------------------------------------
const commands = [
  new SlashCommandBuilder()
    .setName('setup')
    .setDescription(`One-time owner-only setup for the ${SHOP_NAME} Discord server.`)
    .setDMPermission(false),

  new SlashCommandBuilder()
    .setName('addorder')
    .setDescription('Add a completed map art order (upload image directly + server user or plain buyer name).')
    .setDMPermission(false)
    .addStringOption((opt) =>
      opt.setName('title').setDescription('Artwork title').setRequired(true).setMaxLength(100)
    )
    .addStringOption((opt) =>
      opt.setName('size').setDescription('Map size (e.g. 1x1, 2x2, 3x2)').setRequired(true).setMaxLength(40)
    )
    .addStringOption((opt) =>
      opt
        .setName('style')
        .setDescription('Map art build style')
        .setRequired(true)
        .addChoices(
          { name: 'Flat', value: 'Flat' },
          { name: 'Staircase', value: 'Staircase' }
        )
    )
    .addAttachmentOption((opt) =>
      opt.setName('image').setDescription('Upload finished map art image directly (no URL needed!)').setRequired(false)
    )
    .addStringOption((opt) =>
      opt.setName('image_url').setDescription('Or paste a direct http/https image link').setRequired(false)
    )
    .addUserOption((opt) =>
      opt.setName('buyer').setDescription('Buyer in this Discord server (optional if using buyer_name)').setRequired(false)
    )
    .addStringOption((opt) =>
      opt
        .setName('buyer_name')
        .setDescription('Plain buyer name if they are not in your server (e.g. Steve)')
        .setRequired(false)
        .setMaxLength(64)
    )
    .addStringOption((opt) =>
      opt
        .setName('delivery_format')
        .setDescription('Delivery format (e.g. In-game, .litematic, .nbt, world download)')
        .setRequired(false)
        .setMaxLength(60)
    )
    .addStringOption((opt) =>
      opt.setName('notes').setDescription('Optional commission notes').setRequired(false).setMaxLength(500)
    ),

  new SlashCommandBuilder()
    .setName('deleteorder')
    .setDescription('Delete an order from the website and #showcase by Order ID.')
    .setDMPermission(false)
    .addStringOption((opt) =>
      opt.setName('order_id').setDescription('Order ID to delete (e.g. AS-0001 or 1)').setRequired(true).setMaxLength(20)
    ),

  new SlashCommandBuilder()
    .setName('listorders')
    .setDescription('Show recent orders with their Order IDs (Admin/Owner only).')
    .setDMPermission(false),

  new SlashCommandBuilder()
    .setName('getlink')
    .setDescription('Upload an image and get a permanent website link (for tickets or showcase).')
    .setDMPermission(false)
    .addAttachmentOption((opt) =>
      opt.setName('image').setDescription('Image file to upload permanently').setRequired(true)
    ),

  new SlashCommandBuilder()
    .setName('attach')
    .setDescription('Attach and send an image nicely in this chat or order ticket.')
    .setDMPermission(false)
    .addAttachmentOption((opt) =>
      opt.setName('image').setDescription('Image file to share').setRequired(true)
    )
    .addStringOption((opt) =>
      opt.setName('caption').setDescription('Optional note or description').setRequired(false).setMaxLength(500)
    ),

  new SlashCommandBuilder()
    .setName('announce')
    .setDescription('Send a formatted announcement embed to a chosen channel.')
    .setDMPermission(false)
    .addChannelOption((opt) =>
      opt
        .setName('channel')
        .setDescription('Target channel for the announcement')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        .setRequired(true)
    )
    .addStringOption((opt) =>
      opt.setName('title').setDescription('Announcement title').setRequired(true).setMaxLength(150)
    )
    .addStringOption((opt) =>
      opt
        .setName('message')
        .setDescription('Announcement message (use \\n for line breaks)')
        .setRequired(true)
        .setMaxLength(3500)
    )
    .addBooleanOption((opt) =>
      opt.setName('ping_everyone').setDescription('Mention @everyone with this announcement').setRequired(false)
    ),

  new SlashCommandBuilder()
    .setName('rebrand')
    .setDescription('Upgrade server channels, roles, and embeds to the premium emoji style.')
    .setDMPermission(false),
];

// ---------------------------------------------------------------------------
// Discord Client Setup
// ---------------------------------------------------------------------------
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildVoiceStates,
  ],
});

let heartbeatTimer = null;
let isShuttingDown = false;

async function registerSlashCommands() {
  if (!DISCORD_TOKEN || !CLIENT_ID) {
    console.warn('[Commands] Missing DISCORD_TOKEN or CLIENT_ID; skipping command registration.');
    return;
  }
  const rest = new REST({ version: '10' }).setToken(DISCORD_TOKEN);
  const body = commands.map((cmd) => cmd.toJSON());
  try {
    if (GUILD_ID) {
      await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body });
      console.log(`[Commands] Registered ${body.length} slash command(s) for guild ${GUILD_ID}.`);
    } else {
      await rest.put(Routes.applicationCommands(CLIENT_ID), { body });
      console.log(`[Commands] Registered ${body.length} global slash command(s).`);
    }
  } catch (err) {
    console.error('[Commands] Failed to register slash commands:', err.message);
  }
}

async function applyBotIdentity() {
  if (!client.user) return;
  if (client.user.username !== TARGET_BOT_NAME) {
    try {
      await client.user.setUsername(TARGET_BOT_NAME);
      console.log(`[Identity] Bot username updated to "${TARGET_BOT_NAME}".`);
    } catch (err) {
      console.warn(`[Identity] Could not update username: ${err.message}`);
    }
  }

  const config = await loadConfig();
  if (!config.avatarApplied && fs.existsSync(AVATAR_PATH)) {
    try {
      await client.user.setAvatar(fs.readFileSync(AVATAR_PATH));
      config.avatarApplied = true;
      await saveConfig(config);
      console.log('[Identity] Applied assets/bot-avatar.png as bot avatar.');
    } catch (err) {
      console.warn(`[Identity] Could not apply avatar: ${err.message}`);
    }
  }
}

function buildRulesEmbed() {
  return new EmbedBuilder()
    .setColor(0xff1f3d)
    .setTitle(`📜  ${SHOP_NAME.toUpperCase()}  •  STUDIO RULES & TERMS`)
    .setDescription(
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n' +
        'Welcome to our custom Minecraft map art studio. Please follow these guidelines to keep every commission smooth and professional.'
    )
    .addFields(
      {
        name: '🛡️  01 • Respect Everyone',
        value: 'Treat all clients, artists, and staff with respect. Harassment, hate speech, or toxicity results in an instant ban.',
      },
      {
        name: '🚫  02 • No Spam or Self-Promotion',
        value: 'No unsolicited server invites, ads, or DM promotions inside the community.',
      },
      {
        name: '🎨  03 • Serious Commissions Only',
        value: 'Only open an order ticket when you are ready to discuss specs, reference art, and pricing.',
      },
      {
        name: '📐  04 • Clear Reference Material',
        value: 'Share your **In-Game Name (IGN)**, a clear reference image, and your preferred style (`Flat` or `Staircase`).',
      },
      {
        name: '⚡  05 • Verified Delivery & Showcase',
        value: `Every completed commission is logged and displayed in our live portfolio: [Open Showcase Website](${WEBSITE_URL})`,
      }
    )
    .setFooter({ text: `${SHOP_NAME}  •  Official Studio Guidelines` })
    .setTimestamp();
}

function buildPricingEmbed(orderHereChannelId) {
  const orderMention = orderHereChannelId ? `<#${orderHereChannelId}>` : '`#🛒・order-here`';
  return new EmbedBuilder()
    .setColor(0xff1f3d)
    .setTitle(`💎  ${SHOP_NAME.toUpperCase()}  •  COMMISSION PRICING GUIDE`)
    .setDescription(
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n' +
        'Hand-tuned color palettes, razor-sharp contrast, and clean block selection — built for survival servers, lobbies, and collectors.'
    )
    .addFields(
      {
        name: '🗺️  Map Sizes',
        value:
          '▸ **1×1 Icon** (`128×128 px`) — Logos, PFPs, emblems\n' +
          '▸ **2×2 Poster** (`256×256 px`) — Anime, portraits, artwork\n' +
          '▸ **3×2 / 4×3 Mural** — Widescreen scenes & wall displays\n' +
          '▸ **Custom Grid** — Any size tailored to your build',
        inline: false,
      },
      {
        name: '🎨  Build Styles',
        value:
          '▸ **Flat** — Clean, fast, classic 1-layer map palette\n' +
          '▸ **Staircase** — Deep 3D height shading & highest color accuracy',
        inline: false,
      },
      {
        name: '📦  Delivery Format',
        value: '▸ **`In-game (Locked Map Copy)`** — delivered directly to your Minecraft username (IGN)',
        inline: false,
      },
      {
        name: '🔥  Ready for a Quote?',
        value: `Open a private ticket in ${orderMention} and share your reference image — our team responds fast!\n🌐 Browse finished pieces: ${WEBSITE_URL}`,
        inline: false,
      }
    )
    .setFooter({ text: `${SHOP_NAME}  •  Custom Quotes Confirmed Inside Your Ticket` })
    .setTimestamp();
}

function buildOrderDeskPayload() {
  const embed = new EmbedBuilder()
    .setColor(0xff1f3d)
    .setTitle(`🛒  ORDER CUSTOM MINECRAFT MAP ART`)
    .setDescription(
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n' +
        `Commission museum-grade Minecraft map art from **${SHOP_NAME}**.\n\n` +
        '**How It Works:**\n' +
        '> `1️⃣`  Click **Create Order Ticket** below, enter your **IGN** & upload your image\n' +
        '> `2️⃣`  Receive your custom quote inside a private staff channel\n' +
        '> `3️⃣`  Preview your artwork before final delivery\n' +
        '> `4️⃣`  Get your **locked map copy in-game** + featured in our live showcase!\n\n' +
        '**Styles:** `Flat` & `Staircase`\n' +
        '**Format:** `In-game (Locked Map Copy)`'
    )
    .setFooter({ text: `${SHOP_NAME}  •  Private Ticket Support  •  Verified Showcase` })
    .setTimestamp();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('open_order_modal')
      .setLabel('Create Order Ticket')
      .setStyle(ButtonStyle.Danger)
      .setEmoji('🎨'),
    new ButtonBuilder()
      .setLabel('Live Showcase')
      .setStyle(ButtonStyle.Link)
      .setURL(WEBSITE_URL)
      .setEmoji('🌐')
  );

  return { embeds: [embed], components: [row] };
}

async function clearOldBotMessages(channel, botUserId) {
  if (!channel || !channel.isTextBased()) return;
  try {
    const msgs = await channel.messages.fetch({ limit: 20 });
    for (const msg of msgs.values()) {
      if (msg.author && msg.author.id === botUserId) {
        await msg.delete().catch(() => {});
      }
    }
  } catch (err) {
    console.warn(`[Rebrand] Could not clear old bot messages in #${channel.name}:`, err.message);
  }
}

async function applyPremiumStyle(guild, config, reason = 'Premium server rebrand') {
  const results = [];
  const errors = [];

  const rolePlans = [
    { id: config.roles.adminRoleId, name: '👑 Owner', color: 0xff1f3d },
    { id: config.roles.customerRoleId, name: '🎨 Client', color: 0x94a3b8 },
    { id: config.roles.vipRoleId, name: '💎 VIP Collector', color: 0xf59e0b },
  ];

  for (const plan of rolePlans) {
    if (!plan.id) continue;
    try {
      const role = guild.roles.cache.get(plan.id) || (await guild.roles.fetch(plan.id));
      if (role) {
        await role.edit({ name: plan.name, colors: { primaryColor: plan.color }, hoist: true }, reason);
        results.push(`Role → ${plan.name}`);
      }
    } catch (err) {
      errors.push(`Role ${plan.name}: ${err.message}`);
    }
  }

  const channelPlans = [
    {
      id: config.channels.welcomeId,
      name: '👋・welcome',
      topic: `✨ Welcome to ${SHOP_NAME} — Custom Minecraft Map Art Studio • ${WEBSITE_URL}`,
    },
    {
      id: config.channels.rulesId,
      name: '📜・rules',
      topic: `📜 Official studio rules & commission guidelines for ${SHOP_NAME}`,
    },
    {
      id: config.channels.pricingId,
      name: '💎・pricing',
      topic: `💎 Sizes (1x1, 2x2, 3x2, Custom), Flat & Staircase styles, and delivery options`,
    },
    {
      id: config.channels.showcaseId,
      name: '🖼️・showcase',
      topic: `🖼️ Verified completed map art • Live website gallery: ${WEBSITE_URL}`,
    },
    {
      id: config.channels.generalId,
      name: '💬・general',
      topic: `💬 Hang out, share ideas & talk Minecraft map art!`,
    },
    {
      id: config.channels.orderHereId,
      name: '🛒・order-here',
      topic: `🛒 Click "Create Order Ticket" below to commission custom map art`,
    },
    {
      id: config.channels.orderLogsId,
      name: '🛡️・order-logs',
      topic: `🛡️ Private staff audit log • Ticket open, claim, complete & close events`,
    },
  ];

  const categoryRenames = new Map();

  for (const plan of channelPlans) {
    if (!plan.id) continue;
    try {
      const ch = guild.channels.cache.get(plan.id) || (await guild.channels.fetch(plan.id));
      if (!ch) continue;
      await ch.edit({ name: plan.name, topic: plan.topic }, reason);
      results.push(`Channel → #${plan.name}`);

      if (ch.parentId) {
        if (plan.id === config.channels.welcomeId) categoryRenames.set(ch.parentId, '📌 ┃ INFORMATION');
        if (plan.id === config.channels.generalId) categoryRenames.set(ch.parentId, '💬 ┃ COMMUNITY');
        if (plan.id === config.channels.orderHereId) categoryRenames.set(ch.parentId, '🛒 ┃ ORDER DESK');
        if (plan.id === config.channels.orderLogsId) categoryRenames.set(ch.parentId, '🛡️ ┃ STAFF LOGS');
      }
    } catch (err) {
      errors.push(`Channel ${plan.name}: ${err.message}`);
    }
  }

  if (config.channels.activeOrdersCategoryId) {
    categoryRenames.set(config.channels.activeOrdersCategoryId, '🔒 ┃ ACTIVE ORDERS');
  }

  for (const [catId, catName] of categoryRenames.entries()) {
    try {
      const cat = guild.channels.cache.get(catId) || (await guild.channels.fetch(catId));
      if (cat) {
        await cat.edit({ name: catName }, reason);
        results.push(`Category → ${catName}`);
      }
    } catch (err) {
      errors.push(`Category ${catName}: ${err.message}`);
    }
  }

  // Refresh panel embeds cleanly (deletes only previous bot-authored messages)
  const rulesCh = await resolveTextChannel(guild, config.channels.rulesId, 'rules');
  if (rulesCh) {
    await clearOldBotMessages(rulesCh, client.user.id);
    await rulesCh.send({ embeds: [buildRulesEmbed()] }).catch((err) => errors.push(`Rules embed: ${err.message}`));
  }

  const pricingCh = await resolveTextChannel(guild, config.channels.pricingId, 'pricing');
  if (pricingCh) {
    await clearOldBotMessages(pricingCh, client.user.id);
    await pricingCh
      .send({ embeds: [buildPricingEmbed(config.channels.orderHereId)] })
      .catch((err) => errors.push(`Pricing embed: ${err.message}`));
  }

  const orderHereCh = await resolveTextChannel(guild, config.channels.orderHereId, 'order-here');
  if (orderHereCh) {
    await clearOldBotMessages(orderHereCh, client.user.id);
    await orderHereCh.send(buildOrderDeskPayload()).catch((err) => errors.push(`Order embed: ${err.message}`));
  }

  const voiceRes = await ensureVoiceLounge(guild, config, reason);
  results.push(...voiceRes.results);
  errors.push(...voiceRes.errors);

  config.styleVersion = PREMIUM_STYLE_VERSION;
  await saveConfig(config);

  return { results, errors };
}

function buildTempVcControls(ownerId, { isLocked = true, isHidden = false } = {}) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`vc_toggle_lock:${ownerId}`)
      .setLabel(isLocked ? 'Unlock VC' : 'Lock VC')
      .setStyle(isLocked ? ButtonStyle.Success : ButtonStyle.Secondary)
      .setEmoji(isLocked ? '🔓' : '🔒'),
    new ButtonBuilder()
      .setCustomId(`vc_toggle_hide:${ownerId}`)
      .setLabel(isHidden ? 'Show VC' : 'Hide VC')
      .setStyle(isHidden ? ButtonStyle.Primary : ButtonStyle.Secondary)
      .setEmoji(isHidden ? '👁️' : '🙈'),
    new ButtonBuilder()
      .setCustomId(`vc_delete:${ownerId}`)
      .setLabel('Delete VC')
      .setStyle(ButtonStyle.Danger)
      .setEmoji('🗑️')
  );
}

async function ensureVoiceLounge(guild, config, reason = 'Voice Lounge setup') {
  const results = [];
  const errors = [];
  const everyoneId = guild.roles.everyone.id;
  const botId = client.user.id;
  const adminRoleId =
    config.roles.adminRoleId && guild.roles.cache.has(config.roles.adminRoleId)
      ? config.roles.adminRoleId
      : null;

  const findExisting = async (id, predicate) => {
    if (id) {
      const cached = guild.channels.cache.get(id);
      if (cached) return cached;
      try {
        return await guild.channels.fetch(id);
      } catch {
        // Fall through
      }
    }
    return guild.channels.cache.find(predicate) || null;
  };

  try {
    let voiceCategory = await findExisting(
      config.channels.voiceCategoryId,
      (c) => c.type === ChannelType.GuildCategory && c.name.toUpperCase().includes('VOICE LOUNGE')
    );

    if (!voiceCategory) {
      voiceCategory = await guild.channels.create({
        name: '🎙️ ┃ VOICE LOUNGE',
        type: ChannelType.GuildCategory,
        permissionOverwrites: [
          {
            id: everyoneId,
            allow: [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.Connect,
              PermissionFlagsBits.Speak,
              PermissionFlagsBits.Stream,
            ],
          },
          {
            id: botId,
            allow: [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.Connect,
              PermissionFlagsBits.Speak,
              PermissionFlagsBits.ManageChannels,
              PermissionFlagsBits.MoveMembers,
              PermissionFlagsBits.SendMessages,
              PermissionFlagsBits.EmbedLinks,
            ],
          },
        ],
        reason,
      });
      results.push('Category → 🎙️ ┃ VOICE LOUNGE');
    } else if (voiceCategory.name !== '🎙️ ┃ VOICE LOUNGE') {
      await voiceCategory.edit({ name: '🎙️ ┃ VOICE LOUNGE' }, reason).catch(() => {});
    }
    config.channels.voiceCategoryId = voiceCategory.id;

    // 1. Open General VC
    let generalVc = await findExisting(
      config.channels.generalVcId,
      (c) => c.type === ChannelType.GuildVoice && c.name.toLowerCase().includes('general-vc')
    );
    if (!generalVc) {
      generalVc = await guild.channels.create({
        name: '🔊・general-vc',
        type: ChannelType.GuildVoice,
        parent: voiceCategory.id,
        permissionOverwrites: [
          {
            id: everyoneId,
            allow: [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.Connect,
              PermissionFlagsBits.Speak,
              PermissionFlagsBits.Stream,
            ],
          },
          {
            id: botId,
            allow: [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.Connect,
              PermissionFlagsBits.ManageChannels,
            ],
          },
        ],
        reason,
      });
      results.push('Voice → 🔊・general-vc');
    }
    config.channels.generalVcId = generalVc.id;

    // 2. Private Locked VC (visible with padlock, Owner/Admin + VIP Collector allowed)
    let privateVc = await findExisting(
      config.channels.privateVcId,
      (c) => c.type === ChannelType.GuildVoice && c.name.toLowerCase().includes('private-vc')
    );
    if (!privateVc) {
      const privateOverwrites = [
        {
          id: everyoneId,
          allow: [PermissionFlagsBits.ViewChannel],
          deny: [PermissionFlagsBits.Connect],
        },
        {
          id: botId,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.Connect,
            PermissionFlagsBits.Speak,
            PermissionFlagsBits.ManageChannels,
            PermissionFlagsBits.MoveMembers,
          ],
        },
      ];
      if (adminRoleId) {
        privateOverwrites.push({
          id: adminRoleId,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.Connect,
            PermissionFlagsBits.Speak,
            PermissionFlagsBits.Stream,
            PermissionFlagsBits.MoveMembers,
            PermissionFlagsBits.MuteMembers,
            PermissionFlagsBits.DeafenMembers,
          ],
        });
      }
      if (config.roles.vipRoleId && guild.roles.cache.has(config.roles.vipRoleId)) {
        privateOverwrites.push({
          id: config.roles.vipRoleId,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.Connect,
            PermissionFlagsBits.Speak,
            PermissionFlagsBits.Stream,
          ],
        });
      }
      privateVc = await guild.channels.create({
        name: '🔒・private-vc',
        type: ChannelType.GuildVoice,
        parent: voiceCategory.id,
        permissionOverwrites: privateOverwrites,
        reason,
      });
      results.push('Voice → 🔒・private-vc');
    }
    config.channels.privateVcId = privateVc.id;

    // 3. Join-to-Create VC (people join here to automatically spawn a new private locked VC)
    let createVc = await findExisting(
      config.channels.createVcId,
      (c) => c.type === ChannelType.GuildVoice && c.name.toLowerCase().includes('create-vc')
    );
    if (!createVc) {
      createVc = await guild.channels.create({
        name: '➕・create-vc',
        type: ChannelType.GuildVoice,
        parent: voiceCategory.id,
        userLimit: 1,
        permissionOverwrites: [
          {
            id: everyoneId,
            allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect],
            deny: [PermissionFlagsBits.Speak],
          },
          {
            id: botId,
            allow: [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.Connect,
              PermissionFlagsBits.MoveMembers,
              PermissionFlagsBits.ManageChannels,
            ],
          },
        ],
        reason,
      });
      results.push('Voice → ➕・create-vc');
    }
    config.channels.createVcId = createVc.id;

    await saveConfig(config);
  } catch (err) {
    errors.push(`Voice Lounge: ${err.message}`);
  }

  return { results, errors };
}

async function handleRebrandCommand(interaction) {
  const config = await loadConfig();
  if (!isAdminMember(interaction.member, interaction.user.id, config)) {
    return interaction.reply({
      content: '⛔ Unauthorized. Only Owner / Admin staff can run `/rebrand`.',
      flags: MessageFlags.Ephemeral,
    });
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const { results, errors } = await applyPremiumStyle(
    interaction.guild,
    config,
    `/rebrand by ${interaction.user.tag}`
  );

  let reply = `✨ **Premium server rebrand complete!** (${results.length} updates applied)\n`;
  if (errors.length > 0) {
    reply += `\n⚠️ **Warnings:**\n${errors.map((e) => `• ${e}`).join('\n')}`;
  }
  return interaction.editReply({ content: reply.slice(0, 1950) });
}

async function ensureImagePermissions(guild, config) {
  const updated = [];
  const errors = [];
  const everyoneId = guild.roles.everyone.id;

  // 1. Ensure #💬・general and its parent category explicitly allow AttachFiles & EmbedLinks for everyone
  try {
    const generalCh = await resolveTextChannel(guild, config.channels.generalId, 'general');
    if (generalCh) {
      await generalCh.permissionOverwrites.edit(everyoneId, {
        ViewChannel: true,
        SendMessages: true,
        ReadMessageHistory: true,
        AttachFiles: true,
        EmbedLinks: true,
      });
      updated.push('#general (AttachFiles + EmbedLinks ON)');

      if (generalCh.parent) {
        await generalCh.parent.permissionOverwrites
          .edit(everyoneId, {
            ViewChannel: true,
            SendMessages: true,
            ReadMessageHistory: true,
            AttachFiles: true,
            EmbedLinks: true,
          })
          .catch(() => {});
      }
    }
  } catch (err) {
    errors.push(`#general perms: ${err.message}`);
  }

  // 2. Ensure Voice Lounge general/private VCs allow attaching images in VC chat
  for (const vcId of [config.channels.generalVcId, config.channels.privateVcId]) {
    if (!vcId) continue;
    try {
      const vc = guild.channels.cache.get(vcId) || (await guild.channels.fetch(vcId).catch(() => null));
      if (!vc) continue;
      if (vcId === config.channels.generalVcId) {
        await vc.permissionOverwrites.edit(everyoneId, {
          AttachFiles: true,
          EmbedLinks: true,
          SendMessages: true,
        });
        updated.push('#general-vc chat images ON');
      } else if (config.roles.vipRoleId && guild.roles.cache.has(config.roles.vipRoleId)) {
        await vc.permissionOverwrites.edit(config.roles.vipRoleId, {
          AttachFiles: true,
          EmbedLinks: true,
          SendMessages: true,
        });
        updated.push('#private-vc chat images ON');
      }
    } catch (err) {
      errors.push(`VC ${vcId}: ${err.message}`);
    }
  }

  // 3. Ensure every open ticket channel under ACTIVE ORDERS allows buyer & staff to attach images
  const activeCatId = config.channels.activeOrdersCategoryId;
  if (activeCatId) {
    try {
      const fetchedChannels = await guild.channels.fetch();
      const ticketChannels = [...fetchedChannels.values()].filter(
        (ch) => ch && ch.parentId === activeCatId && ch.isTextBased()
      );
      for (const ch of ticketChannels) {
        const owIds = [...ch.permissionOverwrites.cache.keys()].filter((id) => id !== everyoneId);
        for (const owId of owIds) {
          await ch.permissionOverwrites
            .edit(owId, { AttachFiles: true, EmbedLinks: true, SendMessages: true })
            .catch(() => {});
        }
        updated.push(`Ticket #${ch.name} images ON`);
      }
    } catch (err) {
      errors.push(`Active ticket perms: ${err.message}`);
    }
  }

  return { updated, errors };
}

async function handleAttachCommand(interaction) {
  const attachment = interaction.options.getAttachment('image', true);
  const caption = (interaction.options.getString('caption') || '').trim();
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    const isTicket =
      interaction.channel &&
      interaction.channel.parentId === (await loadConfig()).channels.activeOrdersCategoryId;
    const prefix = isTicket ? 'ticket-refs' : 'ticket-refs';
    const { imageUrl } = await persistAttachmentToBlob(attachment, prefix);

    const embed = new EmbedBuilder()
      .setColor(0xff1f3d)
      .setAuthor({
        name: interaction.user.globalName || interaction.user.username,
        iconURL: interaction.user.displayAvatarURL({ extension: 'png', size: 64 }),
      })
      .setImage(imageUrl)
      .setFooter({ text: `${SHOP_NAME} • Attached Image` })
      .setTimestamp();

    if (caption) embed.setDescription(caption);

    await interaction.channel.send({ embeds: [embed] });
    return interaction.editReply({ content: '✅ Image sent in this channel!' });
  } catch (err) {
    console.error('[Attach] Error:', err);
    return interaction.editReply({ content: `❌ Could not attach image: \`${err.message}\`` });
  }
}

async function handleTicketAttachButton(interaction) {
  const config = await loadConfig();
  const meta = parseTicketTopic(interaction.channel.topic);
  const allowed =
    isAdminMember(interaction.member, interaction.user.id, config) || meta.buyerId === interaction.user.id;

  if (!allowed) {
    return interaction.reply({
      content: '⛔ Only the ticket buyer or Owner / Admin staff can attach images to this ticket.',
      flags: MessageFlags.Ephemeral,
    });
  }

  const modal = new ModalBuilder()
    .setCustomId('ticket_attach_modal')
    .setTitle('Attach Image to Order Ticket')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Select Image File')
        .setDescription('Upload PNG, JPG, WebP, or GIF reference/preview art')
        .setFileUploadComponent(
          new FileUploadBuilder()
            .setCustomId('attach_image_file')
            .setFileTypes('image')
            .setMaxValues(1)
            .setRequired(true)
        ),
      new LabelBuilder()
        .setLabel('Caption / Notes (Optional)')
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId('attach_caption')
            .setStyle(TextInputStyle.Paragraph)
            .setPlaceholder('Any notes about this reference or preview image...')
            .setRequired(false)
            .setMaxLength(500)
        )
    );

  return interaction.showModal(modal);
}

async function handleTicketAttachModalSubmit(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  let uploaded = null;
  try {
    const files = interaction.fields.getUploadedFiles('attach_image_file');
    if (files && files.size > 0) uploaded = files.first();
  } catch {
    uploaded = null;
  }

  if (!uploaded) {
    return interaction.editReply({ content: '❌ No image file was uploaded. Please try again.' });
  }

  const caption = (interaction.fields.getTextInputValue('attach_caption') || '').trim();

  try {
    const { imageUrl } = await persistAttachmentToBlob(uploaded, 'ticket-refs');

    const embed = new EmbedBuilder()
      .setColor(0xff1f3d)
      .setTitle('📎 Image Attached')
      .setAuthor({
        name: interaction.user.globalName || interaction.user.username,
        iconURL: interaction.user.displayAvatarURL({ extension: 'png', size: 64 }),
      })
      .setImage(imageUrl)
      .setFooter({ text: `${SHOP_NAME} • Saved permanently for this ticket` })
      .setTimestamp();

    if (caption) embed.setDescription(caption);

    await interaction.channel.send({ embeds: [embed] });
    return interaction.editReply({ content: '✅ Image uploaded and posted in your ticket!' });
  } catch (err) {
    console.error('[TicketAttach] Error:', err);
    return interaction.editReply({ content: `❌ Failed to upload image: \`${err.message}\`` });
  }
}

client.once(Events.ClientReady, async (readyClient) => {
  console.log(`[Daemon] Logged in as ${readyClient.user.tag} (${readyClient.user.id})`);
  console.log(`[Storage] Vercel Blob enabled: ${HAS_BLOB}`);

  try {
    readyClient.user.setActivity(`🎨 Custom Map Art • ${SHOP_NAME}`, { type: 3 });
  } catch {
    // Non-fatal
  }

  // Load state into memory once on startup (no 60s write loop to protect Blob quota!)
  const [config] = await Promise.all([loadConfig(), loadOrders()]);
  await writeHeartbeat(true);

  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }

  await applyBotIdentity();
  await registerSlashCommands();

  // Automatically apply any missing style upgrades (v2 rebrand / v3 Voice Lounge / v4 Admin Upload Channel)
  if (config.setupCompleted && (Number(config.styleVersion) || 0) < PREMIUM_STYLE_VERSION) {
    const targetGuildId = config.setupGuildId || GUILD_ID;
    if (targetGuildId) {
      try {
        const guild =
          readyClient.guilds.cache.get(targetGuildId) || (await readyClient.guilds.fetch(targetGuildId));
        if (guild) {
          const currentStyle = Number(config.styleVersion) || 0;
          if (currentStyle < 2) {
            console.log(`[Rebrand] Applying premium emoji style v2 to ${guild.name}...`);
            const { results, errors } = await applyPremiumStyle(
              guild,
              config,
              'Automatic premium emoji rebrand v2'
            );
            console.log(`[Rebrand] Done: ${results.length} updates applied, ${errors.length} warning(s).`);
            if (errors.length > 0) console.warn('[Rebrand] Warnings:', errors.join(' | '));
          } else {
            if (currentStyle < 3) {
              console.log(`[Voice] Setting up Voice Lounge v3 for ${guild.name}...`);
              const voiceRes = await ensureVoiceLounge(guild, config, 'Automatic Voice Lounge v3');
              console.log(`[Voice] Done: ${voiceRes.results.length} channel(s) created, ${voiceRes.errors.length} warning(s).`);
            }
            if (currentStyle < 4) {
              console.log(`[Admin] Setting up 📸・upload-images channel v4...`);
              const uploadRes = await ensureUploadImagesChannel(guild, config, 'Admin upload images channel v4');
              console.log(`[Admin] Done: ${uploadRes.results.length} update(s), ${uploadRes.errors.length} warning(s).`);
            }
            if (currentStyle < 5) {
              console.log(`[Links] Refreshing website URL links to ${WEBSITE_URL} (v5)...`);
              const welcomeCh = await resolveTextChannel(guild, config.channels.welcomeId, 'welcome');
              if (welcomeCh) {
                await welcomeCh
                  .setTopic(`✨ Welcome to ${SHOP_NAME} — Custom Minecraft Map Art Studio • ${WEBSITE_URL}`)
                  .catch(() => {});
              }
              const showcaseCh = await resolveTextChannel(guild, config.channels.showcaseId, 'showcase');
              if (showcaseCh) {
                await showcaseCh
                  .setTopic(`🖼️ Verified completed map art • Live website gallery: ${WEBSITE_URL}`)
                  .catch(() => {});
              }
              const rulesCh = await resolveTextChannel(guild, config.channels.rulesId, 'rules');
              if (rulesCh) {
                await clearOldBotMessages(rulesCh, client.user.id);
                await rulesCh.send({ embeds: [buildRulesEmbed()] }).catch(() => {});
              }
              const pricingCh = await resolveTextChannel(guild, config.channels.pricingId, 'pricing');
              if (pricingCh) {
                await clearOldBotMessages(pricingCh, client.user.id);
                await pricingCh.send({ embeds: [buildPricingEmbed(config.channels.orderHereId)] }).catch(() => {});
              }
              const orderHereCh = await resolveTextChannel(guild, config.channels.orderHereId, 'order-here');
              if (orderHereCh) {
                await clearOldBotMessages(orderHereCh, client.user.id);
                await orderHereCh.send(buildOrderDeskPayload()).catch(() => {});
              }
              console.log(`[Links] Updated all Discord links to ${WEBSITE_URL}.`);
            }
            if (currentStyle < 6) {
              console.log(`[Perms] Enabling image/file attachments in chat & tickets (v6)...`);
              const permRes = await ensureImagePermissions(guild, config);
              console.log(`[Perms] Done: ${permRes.updated.join(', ') || 'checked'}, ${permRes.errors.length} warning(s).`);
              if (permRes.errors.length > 0) console.warn('[Perms] Warnings:', permRes.errors.join(' | '));
            }
            if (currentStyle < 7) {
              console.log(`[Panels] Refreshing rules, pricing & order desk for In-game Locked Map Copy + IGN (v7)...`);
              const rulesCh = await resolveTextChannel(guild, config.channels.rulesId, 'rules');
              if (rulesCh) {
                await clearOldBotMessages(rulesCh, client.user.id);
                await rulesCh.send({ embeds: [buildRulesEmbed()] }).catch(() => {});
              }
              const pricingCh = await resolveTextChannel(guild, config.channels.pricingId, 'pricing');
              if (pricingCh) {
                await clearOldBotMessages(pricingCh, client.user.id);
                await pricingCh.send({ embeds: [buildPricingEmbed(config.channels.orderHereId)] }).catch(() => {});
              }
              const orderHereCh = await resolveTextChannel(guild, config.channels.orderHereId, 'order-here');
              if (orderHereCh) {
                await clearOldBotMessages(orderHereCh, client.user.id);
                await orderHereCh.send(buildOrderDeskPayload()).catch(() => {});
              }
              console.log('[Panels] Updated order desk panels (v7).');
            }
            config.styleVersion = PREMIUM_STYLE_VERSION;
            await saveConfig(config);
          }
        }
      } catch (err) {
        console.warn('[Rebrand] Automatic upgrade skipped:', err.message);
      }
    }
  }
});

client.on(Events.ShardDisconnect, () => {
  if (!isShuttingDown) writeHeartbeat(false);
});

client.on(Events.ShardResume, () => {
  if (!isShuttingDown) writeHeartbeat(true);
});

// ---------------------------------------------------------------------------
// Welcome System (GuildMemberAdd)
// ---------------------------------------------------------------------------
client.on(Events.GuildMemberAdd, async (member) => {
  const config = await loadConfig();

  if (config.roles.customerRoleId) {
    try {
      await member.roles.add(config.roles.customerRoleId, 'Auto-assigned Verified Member role on join');
    } catch (err) {
      console.warn(`[Welcome] Failed to assign customer role:`, err.message);
    }
  }

  const welcomeChannel = await resolveTextChannel(member.guild, config.channels.welcomeId, 'welcome');
  if (!welcomeChannel) return;

  const rulesRef = config.channels.rulesId ? `<#${config.channels.rulesId}>` : '`#rules`';
  const showcaseRef = config.channels.showcaseId ? `<#${config.channels.showcaseId}>` : '`#showcase`';
  const orderRef = config.channels.orderHereId ? `<#${config.channels.orderHereId}>` : '`#order-here`';

  const welcomeEmbed = new EmbedBuilder()
    .setColor(0xff1f3d)
    .setTitle(`✨  WELCOME TO ${SHOP_NAME.toUpperCase()}!`)
    .setDescription(
      '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n' +
        `Hey ${member}, welcome to the official **${SHOP_NAME}** custom Minecraft map art studio!\n\n` +
        `▸ 👥  Member **#${member.guild.memberCount}**\n` +
        `▸ 📜  Read the rules in ${rulesRef}\n` +
        `▸ 🖼️  Browse verified builds in ${showcaseRef}\n` +
        `▸ 🛒  Place a custom order in ${orderRef}\n` +
        `▸ 🌐  Live Showcase Website: ${WEBSITE_URL}`
    )
    .setThumbnail(member.user.displayAvatarURL({ extension: 'png', size: 256 }))
    .setFooter({ text: `${SHOP_NAME}  •  Member #${member.guild.memberCount}` })
    .setTimestamp();

  const welcomeRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setLabel('View Live Showcase')
      .setStyle(ButtonStyle.Link)
      .setURL(WEBSITE_URL)
      .setEmoji('🌐')
  );

  await welcomeChannel
    .send({ content: `👋 Welcome ${member}! Check out our live gallery: ${WEBSITE_URL}`, embeds: [welcomeEmbed], components: [welcomeRow] })
    .catch((err) => console.warn('[Welcome] Could not send welcome message:', err.message));
});

// ---------------------------------------------------------------------------
// Command Handlers
// ---------------------------------------------------------------------------
async function handleSetupCommand(interaction) {
  if (!OWNER_ID || interaction.user.id !== OWNER_ID) {
    return interaction.reply({
      content: '⛔ Unauthorized. Only the configured server owner (`OWNER_ID`) can run `/setup`.',
      flags: MessageFlags.Ephemeral,
    });
  }

  const config = await loadConfig();
  if (config.setupCompleted) {
    return interaction.reply({
      content:
        `🔒 Setup has **already been completed**` +
        (config.setupGuildId ? ` for guild \`${config.setupGuildId}\`` : '') +
        `.\nTo prevent duplicate channels or resetting the server, \`/setup\` is strictly one-time only.`,
      flags: MessageFlags.Ephemeral,
    });
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const guild = interaction.guild;
  const botMember = guild.members.me;
  const warnings = [];

  if (!botMember || !botMember.permissions.has(PermissionFlagsBits.Administrator)) {
    return interaction.editReply({
      content: '❌ The bot is missing **Administrator** permission in this server.',
    });
  }

  try {
    if (guild.name !== SHOP_NAME) {
      await guild.setName(SHOP_NAME, `${SHOP_NAME} initial setup`);
    }
  } catch (err) {
    warnings.push(`Could not rename server: ${err.message}`);
  }

  try {
    const adminRole = await guild.roles.create({
      name: 'Owner / Admin',
      color: COLORS.red,
      hoist: true,
      mentionable: true,
      permissions: [PermissionFlagsBits.Administrator],
      reason: `${SHOP_NAME} setup - Staff role`,
    });

    const customerRole = await guild.roles.create({
      name: 'Verified Member',
      color: COLORS.gray,
      hoist: true,
      mentionable: false,
      reason: `${SHOP_NAME} setup - Auto-assigned customer role`,
    });

    const vipRole = await guild.roles.create({
      name: 'VIP Client',
      color: COLORS.gold,
      hoist: true,
      mentionable: false,
      reason: `${SHOP_NAME} setup - Completed buyers role`,
    });

    try {
      const ownerMember = await guild.members.fetch(interaction.user.id);
      if (ownerMember) await ownerMember.roles.add(adminRole, 'Initial /setup owner assignment');
    } catch (err) {
      warnings.push(`Could not assign Owner / Admin role to you: ${err.message}`);
    }

    const everyoneId = guild.roles.everyone.id;
    const botId = client.user.id;

    const readOnlyOverwrites = [
      {
        id: everyoneId,
        allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
        deny: [PermissionFlagsBits.SendMessages, PermissionFlagsBits.AddReactions],
      },
      {
        id: adminRole.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.ManageMessages,
          PermissionFlagsBits.AttachFiles,
          PermissionFlagsBits.EmbedLinks,
        ],
      },
      {
        id: botId,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.EmbedLinks,
          PermissionFlagsBits.AttachFiles,
        ],
      },
    ];

    const openCommunityOverwrites = [
      {
        id: everyoneId,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.EmbedLinks,
          PermissionFlagsBits.AttachFiles,
        ],
      },
      {
        id: adminRole.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.ManageMessages,
        ],
      },
      {
        id: botId,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.EmbedLinks,
        ],
      },
    ];

    const privateStaffOverwrites = [
      { id: everyoneId, deny: [PermissionFlagsBits.ViewChannel] },
      {
        id: adminRole.id,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.AttachFiles,
          PermissionFlagsBits.EmbedLinks,
          PermissionFlagsBits.ManageChannels,
          PermissionFlagsBits.ManageMessages,
        ],
      },
      {
        id: botId,
        allow: [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.ReadMessageHistory,
          PermissionFlagsBits.AttachFiles,
          PermissionFlagsBits.EmbedLinks,
          PermissionFlagsBits.ManageChannels,
          PermissionFlagsBits.ManageMessages,
        ],
      },
    ];

    const infoCategory = await guild.channels.create({
      name: 'INFORMATION',
      type: ChannelType.GuildCategory,
      permissionOverwrites: readOnlyOverwrites,
    });
    const welcomeChannel = await guild.channels.create({
      name: 'welcome',
      type: ChannelType.GuildText,
      parent: infoCategory.id,
      permissionOverwrites: readOnlyOverwrites,
    });
    const rulesChannel = await guild.channels.create({
      name: 'rules',
      type: ChannelType.GuildText,
      parent: infoCategory.id,
      permissionOverwrites: readOnlyOverwrites,
    });
    const pricingChannel = await guild.channels.create({
      name: 'pricing',
      type: ChannelType.GuildText,
      parent: infoCategory.id,
      permissionOverwrites: readOnlyOverwrites,
    });
    const showcaseChannel = await guild.channels.create({
      name: 'showcase',
      type: ChannelType.GuildText,
      parent: infoCategory.id,
      permissionOverwrites: readOnlyOverwrites,
    });

    const communityCategory = await guild.channels.create({
      name: 'COMMUNITY',
      type: ChannelType.GuildCategory,
      permissionOverwrites: openCommunityOverwrites,
    });
    const generalChannel = await guild.channels.create({
      name: 'general-chat',
      type: ChannelType.GuildText,
      parent: communityCategory.id,
      permissionOverwrites: openCommunityOverwrites,
    });

    const ordersCategory = await guild.channels.create({
      name: 'ORDERS',
      type: ChannelType.GuildCategory,
      permissionOverwrites: readOnlyOverwrites,
    });
    const orderHereChannel = await guild.channels.create({
      name: 'order-here',
      type: ChannelType.GuildText,
      parent: ordersCategory.id,
      permissionOverwrites: readOnlyOverwrites,
    });

    const activeOrdersCategory = await guild.channels.create({
      name: 'ACTIVE ORDERS',
      type: ChannelType.GuildCategory,
      permissionOverwrites: privateStaffOverwrites,
    });

    const staffLogsCategory = await guild.channels.create({
      name: 'STAFF LOGS',
      type: ChannelType.GuildCategory,
      permissionOverwrites: privateStaffOverwrites,
    });
    const orderLogsChannel = await guild.channels.create({
      name: 'order-logs',
      type: ChannelType.GuildText,
      parent: staffLogsCategory.id,
      permissionOverwrites: privateStaffOverwrites,
    });

    await rulesChannel.send({
      embeds: [
        new EmbedBuilder()
          .setColor(COLORS.red)
          .setTitle(`📜 ${SHOP_NAME} — Server Rules & Terms`)
          .addFields(
            { name: '1. Be Respectful', value: 'Treat all members, clients, and staff with respect.' },
            { name: '2. No Spam or Self-Promo', value: 'Keep channels on topic. No unsolicited ads or DM spam.' },
            { name: '3. Serious Commissions Only', value: `Open a ticket in <#${orderHereChannel.id}> when ready to order.` },
            { name: '4. Clear References', value: 'Share clear reference links, size, style, and delivery format.' }
          )
          .setFooter({ text: `${SHOP_NAME} • Official Guidelines` })
          .setTimestamp(),
      ],
    });

    await pricingChannel.send({
      embeds: [
        new EmbedBuilder()
          .setColor(COLORS.red)
          .setTitle(`💎 ${SHOP_NAME} — Pricing Guide`)
          .addFields(
            { name: '🗺️ Popular Sizes', value: '• **1×1** (128×128)\n• **2×2** (256×256)\n• **3×2 / 4×3**\n• **Custom**' },
            { name: '🎨 Styles', value: '• **Flat**\n• **Staircase** (3× depth shading)' },
            { name: '📦 Delivery', value: '`In-game` • `.litematic` • `.nbt` • `World Download`' }
          )
          .setFooter({ text: `${SHOP_NAME} • Open a ticket for an exact quote` })
          .setTimestamp(),
      ],
    });

    await orderHereChannel.send({
      embeds: [
        new EmbedBuilder()
          .setColor(COLORS.red)
          .setTitle('🛒 Order Custom Minecraft Map Art')
          .setDescription(
            `Click **Create Order Ticket** below to open a private commission channel with the **${SHOP_NAME}** team.`
          )
          .setFooter({ text: `${SHOP_NAME} • Fast Response • Verified Showcase` })
          .setTimestamp(),
      ],
      components: [
        new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId('open_order_modal')
            .setLabel('Create Order Ticket')
            .setStyle(ButtonStyle.Danger)
            .setEmoji('🎨')
        ),
      ],
    });

    await saveConfig({
      ...config,
      setupCompleted: true,
      setupGuildId: guild.id,
      roles: {
        adminRoleId: adminRole.id,
        customerRoleId: customerRole.id,
        vipRoleId: vipRole.id,
      },
      channels: {
        welcomeId: welcomeChannel.id,
        rulesId: rulesChannel.id,
        pricingId: pricingChannel.id,
        showcaseId: showcaseChannel.id,
        generalId: generalChannel.id,
        orderHereId: orderHereChannel.id,
        activeOrdersCategoryId: activeOrdersCategory.id,
        orderLogsId: orderLogsChannel.id,
      },
    });

    let msg = `✅ **${SHOP_NAME} server setup complete!**\n• \`setupCompleted: true\` saved.`;
    if (warnings.length) msg += `\n\n⚠️ ${warnings.join('\n')}`;
    return interaction.editReply({ content: msg });
  } catch (err) {
    console.error('[Setup] Error:', err);
    return interaction.editReply({ content: `❌ Setup error: \`${err.message}\`` });
  }
}

async function ensureUploadImagesChannel(guild, config, reason = 'Admin image upload channel') {
  const results = [];
  const errors = [];
  try {
    let existing = null;
    if (config.channels.uploadImagesId) {
      existing =
        guild.channels.cache.get(config.channels.uploadImagesId) ||
        (await guild.channels.fetch(config.channels.uploadImagesId).catch(() => null));
    }
    if (!existing) {
      existing = guild.channels.cache.find(
        (c) => c.type === ChannelType.GuildText && c.name.toLowerCase().includes('upload-images')
      );
    }

    if (!existing) {
      const logsChannel = await resolveTextChannel(guild, config.channels.orderLogsId, 'order-logs');
      const parentId = logsChannel ? logsChannel.parentId : undefined;
      const overwrites = [
        { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
        {
          id: client.user.id,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.ReadMessageHistory,
            PermissionFlagsBits.AttachFiles,
            PermissionFlagsBits.EmbedLinks,
          ],
        },
      ];
      if (config.roles.adminRoleId && guild.roles.cache.has(config.roles.adminRoleId)) {
        overwrites.push({
          id: config.roles.adminRoleId,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.ReadMessageHistory,
            PermissionFlagsBits.AttachFiles,
            PermissionFlagsBits.EmbedLinks,
            PermissionFlagsBits.ManageMessages,
          ],
        });
      }

      existing = await guild.channels.create({
        name: '📸・upload-images',
        type: ChannelType.GuildText,
        parent: parentId,
        topic: '📸 Private admin image uploader — use /getlink to get permanent URLs or /addorder to upload directly!',
        permissionOverwrites: overwrites,
        reason,
      });

      const guideEmbed = new EmbedBuilder()
        .setColor(0xff1f3d)
        .setTitle('📸  Admin Image Upload Hub')
        .setDescription(
          'No more copying Discord URLs manually! You have **2 easy ways** to upload map art images permanently:\n\n' +
            '▸ **`/addorder`** — Drag & drop the image straight into the **`image`** option (works with a Discord user OR plain `buyer_name`!).\n' +
            '▸ **`/getlink`** — Upload an image here to get a **permanent website link** (never expires!) to paste into any order ticket modal.\n\n' +
            '▸ **`/listorders`** — View all recent Order IDs.\n' +
            '▸ **`/deleteorder`** — Delete any order from the website & `#🖼️・showcase` by Order ID (e.g. `AS-0001`).'
        )
        .setFooter({ text: `${SHOP_NAME} • Private Staff Only` })
        .setTimestamp();

      await existing.send({ embeds: [guideEmbed] }).catch(() => {});
      results.push('Channel → #📸・upload-images');
    }

    config.channels.uploadImagesId = existing.id;
    await saveConfig(config);
  } catch (err) {
    errors.push(`Upload channel: ${err.message}`);
  }
  return { results, errors };
}

async function handleAddOrderCommand(interaction) {
  const config = await loadConfig();
  if (!isAdminMember(interaction.member, interaction.user.id, config)) {
    return interaction.reply({
      content: '⛔ Unauthorized. Only Owner / Admin staff can use `/addorder`.',
      flags: MessageFlags.Ephemeral,
    });
  }

  const buyerUser = interaction.options.getUser('buyer');
  const buyerName = (interaction.options.getString('buyer_name') || '').trim();
  const title = interaction.options.getString('title', true);
  const size = interaction.options.getString('size', true);
  const style = interaction.options.getString('style', true);
  const imageAttachment = interaction.options.getAttachment('image');
  const rawImageUrl = (interaction.options.getString('image_url') || '').trim();
  const deliveryFormat = interaction.options.getString('delivery_format') || 'Custom';
  const notes = interaction.options.getString('notes') || '';

  if (!buyerUser && !buyerName) {
    return interaction.reply({
      content: '❌ Please provide either **`buyer`** (a Discord user) or **`buyer_name`** (just type a name).',
      flags: MessageFlags.Ephemeral,
    });
  }

  if (!imageAttachment && !rawImageUrl) {
    return interaction.reply({
      content: '❌ Please attach an image file in **`image`** OR paste a link in **`image_url`**.',
      flags: MessageFlags.Ephemeral,
    });
  }

  if (!imageAttachment && !isHttpUrl(rawImageUrl)) {
    return interaction.reply({
      content: '❌ Please provide a valid `http://` or `https://` image URL (or upload the image file directly in `image`).',
      flags: MessageFlags.Ephemeral,
    });
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    let finalImageUrl = rawImageUrl;
    let imageBlobKey = null;

    if (imageAttachment) {
      const uploaded = await persistAttachmentToBlob(imageAttachment, 'showcase-images');
      finalImageUrl = uploaded.imageUrl;
      imageBlobKey = uploaded.imageBlobKey;
    }

    const { order, totalOrders } = await recordCompletedOrder({
      guild: interaction.guild,
      config,
      buyerUser: buyerUser || null,
      buyerName: buyerUser ? null : buyerName,
      buyerFallbackId: buyerUser ? buyerUser.id : 'external',
      title,
      size,
      style,
      deliveryFormat,
      imageUrl: finalImageUrl,
      imageBlobKey,
      notes,
      staffUser: interaction.user,
    });

    const buyerSummary = buyerUser ? `<@${buyerUser.id}>` : `**${buyerName}**`;
    return interaction.editReply({
      content:
        `✅ Added order **${order.orderId}** — *${order.title}* for ${buyerSummary}.\n` +
        `• Image saved permanently & synced live to ${WEBSITE_URL} (Total orders: **${totalOrders}**).`,
    });
  } catch (err) {
    console.error('[AddOrder] Error:', err);
    return interaction.editReply({ content: `❌ Failed to add order: \`${err.message}\`` });
  }
}

async function handleDeleteOrderCommand(interaction) {
  const config = await loadConfig();
  if (!isAdminMember(interaction.member, interaction.user.id, config)) {
    return interaction.reply({
      content: '⛔ Unauthorized. Only Owner / Admin staff can use `/deleteorder`.',
      flags: MessageFlags.Ephemeral,
    });
  }

  const rawId = interaction.options.getString('order_id', true).trim().toUpperCase();
  const normalizedId = /^\d+$/.test(rawId) ? formatOrderId(Number(rawId)) : rawId;

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const ordersData = await loadOrders();
  const idx = ordersData.orders.findIndex((o) => String(o.orderId || '').toUpperCase() === normalizedId);

  if (idx === -1) {
    return interaction.editReply({
      content: `❌ Order \`${normalizedId}\` not found. Use \`/listorders\` to check existing Order IDs.`,
    });
  }

  const [removed] = ordersData.orders.splice(idx, 1);
  ordersData.totalOrders = ordersData.orders.length;
  await saveOrders(ordersData);

  // Clean up stored image blob if it was uploaded through the bot
  if (HAS_BLOB && removed.imageBlobKey) {
    await del(removed.imageBlobKey).catch((err) => {
      console.warn('[DeleteOrder] Could not delete image blob:', err.message);
    });
  }

  // Try removing the matching bot embed from #🖼️・showcase
  let showcaseDeleted = false;
  const showcaseCh = await resolveTextChannel(interaction.guild, config.channels.showcaseId, 'showcase');
  if (showcaseCh) {
    try {
      const msgs = await showcaseCh.messages.fetch({ limit: 50 });
      for (const msg of msgs.values()) {
        if (msg.author.id !== client.user.id) continue;
        const embedText = JSON.stringify(msg.embeds.map((e) => e.toJSON()));
        if (embedText.includes(removed.orderId)) {
          await msg.delete().catch(() => {});
          showcaseDeleted = true;
          break;
        }
      }
    } catch (err) {
      console.warn('[DeleteOrder] Could not scan #showcase:', err.message);
    }
  }

  await logToOrderLogs(
    interaction.guild,
    config,
    new EmbedBuilder()
      .setColor(COLORS.darkRed)
      .setTitle(`🗑️ Order Deleted • ${removed.orderId}`)
      .addFields(
        { name: 'Artwork', value: removed.title || 'Unknown', inline: true },
        { name: 'Deleted By', value: `<@${interaction.user.id}>`, inline: true },
        { name: 'Remaining Orders', value: `\`${ordersData.totalOrders}\``, inline: true }
      )
      .setTimestamp()
  );

  return interaction.editReply({
    content:
      `🗑️ Deleted order **${removed.orderId}** — *${removed.title}*.\n` +
      `• Removed from website (${WEBSITE_URL}) • Total orders now: **${ordersData.totalOrders}**\n` +
      `• Showcase message deleted: **${showcaseDeleted ? 'Yes' : 'Not found in last 50 messages'}**`,
  });
}

async function handleListOrdersCommand(interaction) {
  const config = await loadConfig();
  if (!isAdminMember(interaction.member, interaction.user.id, config)) {
    return interaction.reply({
      content: '⛔ Unauthorized. Only Owner / Admin staff can use `/listorders`.',
      flags: MessageFlags.Ephemeral,
    });
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const ordersData = await loadOrders();
  if (!ordersData.orders.length) {
    return interaction.editReply({ content: '📭 No orders yet. Use `/addorder` to add your first map art piece!' });
  }

  const lines = ordersData.orders.slice(0, 15).map((o) => {
    const buyerName = (o.buyer && (o.buyer.displayName || o.buyer.username)) || 'Client';
    return `• \`${o.orderId}\` — **${o.title}** (${o.size} • ${o.style}) — *${buyerName}*`;
  });

  const embed = new EmbedBuilder()
    .setColor(0xff1f3d)
    .setTitle(`📋 Recent Orders (${ordersData.totalOrders} total)`)
    .setDescription(lines.join('\n') + (ordersData.orders.length > 15 ? `\n\n_...and ${ordersData.orders.length - 15} more on the website._` : ''))
    .setFooter({ text: 'Use /deleteorder order_id:<ID> to remove any entry' })
    .setTimestamp();

  return interaction.editReply({ embeds: [embed] });
}

async function handleGetLinkCommand(interaction) {
  const config = await loadConfig();
  if (!isAdminMember(interaction.member, interaction.user.id, config)) {
    return interaction.reply({
      content: '⛔ Unauthorized. Only Owner / Admin staff can use `/getlink`.',
      flags: MessageFlags.Ephemeral,
    });
  }

  const attachment = interaction.options.getAttachment('image', true);
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    const { imageUrl } = await persistAttachmentToBlob(attachment, 'showcase-images');

    const uploadCh = await resolveTextChannel(interaction.guild, config.channels.uploadImagesId, 'upload-images');
    if (uploadCh) {
      const logEmbed = new EmbedBuilder()
        .setColor(0xff1f3d)
        .setTitle('📸 Permanent Image Uploaded')
        .setDescription(`Uploaded by <@${interaction.user.id}>\n\`\`\`\n${imageUrl}\n\`\`\``)
        .setImage(imageUrl)
        .setTimestamp();
      await uploadCh.send({ embeds: [logEmbed] }).catch(() => {});
    }

    return interaction.editReply({
      content: `✅ **Permanent link ready (copy & paste into any ticket modal!):**\n\`\`\`\n${imageUrl}\n\`\`\``,
    });
  } catch (err) {
    console.error('[GetLink] Error:', err);
    return interaction.editReply({ content: `❌ Failed to upload image: \`${err.message}\`` });
  }
}

async function handleAnnounceCommand(interaction) {
  const config = await loadConfig();
  if (!isAdminMember(interaction.member, interaction.user.id, config)) {
    return interaction.reply({
      content: '⛔ Unauthorized. Only Owner / Admin staff can use `/announce`.',
      flags: MessageFlags.Ephemeral,
    });
  }

  const targetChannel = interaction.options.getChannel('channel', true);
  const title = interaction.options.getString('title', true);
  const message = interaction.options.getString('message', true).replace(/\\n/g, '\n');
  const pingEveryone = interaction.options.getBoolean('ping_everyone') || false;

  try {
    await targetChannel.send({
      content: pingEveryone ? '@everyone' : undefined,
      embeds: [
        new EmbedBuilder()
          .setColor(COLORS.red)
          .setTitle(`📢 ${title}`)
          .setDescription(message)
          .setFooter({ text: `${SHOP_NAME} • Announcement by ${interaction.user.username}` })
          .setTimestamp(),
      ],
      allowedMentions: pingEveryone ? { parse: ['everyone'] } : { parse: [] },
    });
    return interaction.reply({
      content: `✅ Announcement posted in <#${targetChannel.id}>.`,
      flags: MessageFlags.Ephemeral,
    });
  } catch (err) {
    return interaction.reply({
      content: `❌ Could not send announcement: \`${err.message}\``,
      flags: MessageFlags.Ephemeral,
    });
  }
}

// ---------------------------------------------------------------------------
// Button & Modal Handlers
// ---------------------------------------------------------------------------
async function handleOpenOrderModal(interaction) {
  const modal = new ModalBuilder()
    .setCustomId('order_ticket_modal')
    .setTitle(`New ${SHOP_NAME} Order`.slice(0, 45))
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('In-Game Name (IGN)')
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId('ign')
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('Your exact Minecraft username')
            .setRequired(true)
            .setMaxLength(32)
        ),
      new LabelBuilder()
        .setLabel('Style (Flat or Staircase)')
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId('map_style')
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('Flat or Staircase')
            .setRequired(true)
            .setMaxLength(30)
        ),
      new LabelBuilder()
        .setLabel('Reference Image (Optional)')
        .setDescription('Upload your reference image directly from your device')
        .setFileUploadComponent(
          new FileUploadBuilder()
            .setCustomId('ref_image_file')
            .setFileTypes('image')
            .setMaxValues(1)
            .setRequired(false)
        ),
      new LabelBuilder()
        .setLabel('Reference Link & Notes')
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId('ref_notes')
            .setStyle(TextInputStyle.Paragraph)
            .setPlaceholder('Or paste an image URL plus any colors, framing, or extra notes.')
            .setRequired(false)
            .setMaxLength(1000)
        )
    );

  return interaction.showModal(modal);
}

async function handleOrderModalSubmit(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const guild = interaction.guild;
  const config = await loadConfig();

  const ign = interaction.fields.getTextInputValue('ign').trim();
  const mapStyle = interaction.fields.getTextInputValue('map_style').trim();
  const deliveryFormat = FIXED_DELIVERY_FORMAT;
  const mapSize = FIXED_MAP_SIZE;
  const refNotes = interaction.fields.getTextInputValue('ref_notes').trim();
  let refUrl = extractFirstUrl(refNotes);
  let refAttachment = null;

  try {
    const files = interaction.fields.getUploadedFiles('ref_image_file');
    if (files && files.size > 0) {
      refAttachment = files.first();
      refUrl = refAttachment.url;
    }
  } catch {
    refAttachment = null;
  }

  // Pick a guaranteed unique ticket number even if Blob is suspended/restarted
  let maxExistingTicket = Number(config.ticketCounter) || 0;
  try {
    for (const ch of guild.channels.cache.values()) {
      const m = String(ch.name || '').match(/order-(\d+)/i);
      if (m) maxExistingTicket = Math.max(maxExistingTicket, Number(m[1]));
    }
  } catch {
    // Non-fatal
  }
  config.ticketCounter = maxExistingTicket + 1;
  const ticketNum = String(config.ticketCounter).padStart(4, '0');
  // Persist asynchronously so storage never delays ticket creation
  saveConfig(config).catch(() => {});

  const channelName = `🎨・order-${ticketNum}-${sanitizeChannelSlug(interaction.user.username)}`;
  const topic = [
    `buyerId:${interaction.user.id}`,
    `ign:${sanitizeTopicField(ign, 32)}`,
    `size:${sanitizeTopicField(mapSize, 20)}`,
    `style:${sanitizeTopicField(mapStyle, 30)}`,
    `format:${sanitizeTopicField(deliveryFormat, 40)}`,
    `ticket:${ticketNum}`,
  ]
    .join(' | ')
    .slice(0, 1024);

  const permissionOverwrites = [
    { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
    {
      id: interaction.user.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.EmbedLinks,
      ],
    },
    {
      id: client.user.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.ManageChannels,
        PermissionFlagsBits.ManageMessages,
      ],
    },
  ];

  if (config.roles.adminRoleId && guild.roles.cache.has(config.roles.adminRoleId)) {
    permissionOverwrites.push({
      id: config.roles.adminRoleId,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.ManageChannels,
        PermissionFlagsBits.ManageMessages,
      ],
    });
  }

  let parentCategoryId = config.channels.activeOrdersCategoryId;
  if (parentCategoryId && !guild.channels.cache.has(parentCategoryId)) parentCategoryId = null;
  if (!parentCategoryId) {
    const found = guild.channels.cache.find(
      (c) => c.type === ChannelType.GuildCategory && c.name.toUpperCase().includes('ACTIVE ORDERS')
    );
    if (found) parentCategoryId = found.id;
  }

  try {
    const ticketChannel = await guild.channels.create({
      name: channelName,
      type: ChannelType.GuildText,
      parent: parentCategoryId || undefined,
      topic,
      permissionOverwrites,
      reason: `Order ticket #${ticketNum} opened by ${interaction.user.tag}`,
    });

    const summaryEmbed = new EmbedBuilder()
      .setColor(COLORS.red)
      .setTitle(`🎨 Custom Map Art Order — Ticket #${ticketNum}`)
      .setDescription(
        `Thank you for ordering with **${SHOP_NAME}**, <@${interaction.user.id}>!\nAn admin will review your request and send a quote shortly.`
      )
      .addFields(
        { name: 'Client', value: `<@${interaction.user.id}> (\`@${interaction.user.username}\`)`, inline: true },
        { name: 'In-Game Name (IGN)', value: `\`${ign}\``, inline: true },
        { name: 'Style', value: `\`${mapStyle}\``, inline: true },
        { name: 'Delivery Format', value: `\`${deliveryFormat}\``, inline: false },
        {
          name: 'Reference Link & Notes',
          value: refNotes ? refNotes.slice(0, 1024) : '_No additional notes provided._',
          inline: false,
        }
      )
      .setFooter({ text: `${SHOP_NAME} • Buyer ID: ${interaction.user.id}` })
      .setTimestamp();

    if (refAttachment && isBlobAvailable()) {
      persistAttachmentToBlob(refAttachment, 'ticket-refs')
        .then(async (uploaded) => {
          if (uploaded && uploaded.imageUrl) {
            summaryEmbed.setImage(uploaded.imageUrl);
          }
        })
        .catch(() => {});
    }
    if (refUrl) summaryEmbed.setImage(refUrl);

    const adminPing = config.roles.adminRoleId ? `<@&${config.roles.adminRoleId}>` : '';
    await ticketChannel.send({
      content: adminPing ? `${adminPing} • New order from <@${interaction.user.id}>` : `New order from <@${interaction.user.id}>`,
      embeds: [summaryEmbed],
      components: [buildTicketActionRow()],
    });

    console.log(`[Ticket] Created #${ticketChannel.name} for ${interaction.user.tag}`);

    await logToOrderLogs(
      guild,
      config,
      new EmbedBuilder()
        .setColor(COLORS.blue)
        .setTitle(`🆕 Ticket Opened • #${ticketNum}`)
        .addFields(
          { name: 'Channel', value: `<#${ticketChannel.id}>`, inline: true },
          { name: 'Buyer', value: `<@${interaction.user.id}> (\`@${interaction.user.username}\`)`, inline: true },
          { name: 'IGN / Style', value: `${ign} • ${mapStyle}`, inline: true },
          { name: 'Delivery Format', value: deliveryFormat, inline: true }
        )
        .setTimestamp()
    );

    return interaction.editReply({ content: `✅ Your private order ticket has been created: <#${ticketChannel.id}>` });
  } catch (err) {
    console.error('[Ticket] Failed:', err);
    return interaction.editReply({ content: `❌ Could not create ticket: \`${err.message}\`` });
  }
}

async function handleClaimTicket(interaction) {
  const config = await loadConfig();
  if (!isAdminMember(interaction.member, interaction.user.id, config)) {
    return interaction.reply({
      content: '⛔ Only Owner / Admin staff can claim tickets.',
      flags: MessageFlags.Ephemeral,
    });
  }

  try {
    await interaction.update({
      components: [buildTicketActionRow({ claimDisabled: true, claimedBy: interaction.user.username })],
    });
  } catch {
    await interaction.deferUpdate().catch(() => {});
  }

  await interaction.channel.send({
    embeds: [
      new EmbedBuilder()
        .setColor(COLORS.blue)
        .setDescription(`🙋 This order ticket has been claimed by <@${interaction.user.id}> (\`@${interaction.user.username}\`).`)
        .setTimestamp(),
    ],
  });

  await logToOrderLogs(
    interaction.guild,
    config,
    new EmbedBuilder()
      .setColor(COLORS.blue)
      .setTitle('🙋 Ticket Claimed')
      .addFields(
        { name: 'Channel', value: `<#${interaction.channel.id}>`, inline: true },
        { name: 'Claimed By', value: `<@${interaction.user.id}> (\`@${interaction.user.username}\`)`, inline: true }
      )
      .setTimestamp()
  );
}

async function handleCompleteButton(interaction) {
  const config = await loadConfig();
  if (!isAdminMember(interaction.member, interaction.user.id, config)) {
    return interaction.reply({
      content: '⛔ Only Owner / Admin staff can mark an order complete.',
      flags: MessageFlags.Ephemeral,
    });
  }

  const meta = parseTicketTopic(interaction.channel.topic);
  if (!meta.buyerId) {
    return interaction.reply({
      content: '⚠️ Could not find the buyer ID in this channel topic. Use `/addorder` instead.',
      flags: MessageFlags.Ephemeral,
    });
  }

  const modal = new ModalBuilder()
    .setCustomId('complete_order_modal')
    .setTitle('Mark Order Complete & Showcase')
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Artwork Title')
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId('artwork_title')
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('e.g. Cyberpunk Samurai Portrait')
            .setRequired(true)
            .setMaxLength(100)
        ),
      new LabelBuilder()
        .setLabel('Finished Image (Upload File)')
        .setDescription('Upload finished map art directly (no URL needed!)')
        .setFileUploadComponent(
          new FileUploadBuilder()
            .setCustomId('finished_image_file')
            .setFileTypes('image')
            .setMaxValues(1)
            .setRequired(false)
        ),
      new LabelBuilder()
        .setLabel('Or Finished Image URL')
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId('finished_image_url')
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('https://... (leave empty if uploading file above)')
            .setRequired(false)
            .setMaxLength(500)
        ),
      new LabelBuilder()
        .setLabel('Optional Notes')
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId('completion_notes')
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(false)
            .setMaxLength(500)
        )
    );

  return interaction.showModal(modal);
}

async function handleCompleteModalSubmit(interaction) {
  const config = await loadConfig();
  if (!isAdminMember(interaction.member, interaction.user.id, config)) {
    return interaction.reply({
      content: '⛔ Only Owner / Admin staff can complete orders.',
      flags: MessageFlags.Ephemeral,
    });
  }

  const title = interaction.fields.getTextInputValue('artwork_title').trim();
  const rawImageUrl = (interaction.fields.getTextInputValue('finished_image_url') || '').trim();
  const notes = (interaction.fields.getTextInputValue('completion_notes') || '').trim();

  let uploadedFile = null;
  try {
    const files = interaction.fields.getUploadedFiles('finished_image_file');
    if (files && files.size > 0) uploadedFile = files.first();
  } catch {
    uploadedFile = null;
  }

  if (!uploadedFile && !isHttpUrl(rawImageUrl)) {
    return interaction.reply({
      content: '❌ Please either **upload an image file** OR enter a valid `http://` or `https://` URL.',
      flags: MessageFlags.Ephemeral,
    });
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const meta = parseTicketTopic(interaction.channel.topic);
  let buyerUser = null;
  if (meta.buyerId) {
    try {
      buyerUser = await client.users.fetch(meta.buyerId);
    } catch {
      buyerUser = null;
    }
  }

  try {
    let finalImageUrl = rawImageUrl;
    let imageBlobKey = null;
    if (uploadedFile) {
      const uploaded = await persistAttachmentToBlob(uploadedFile, 'showcase-images');
      finalImageUrl = uploaded.imageUrl;
      imageBlobKey = uploaded.imageBlobKey;
    }

    const { order, totalOrders } = await recordCompletedOrder({
      guild: interaction.guild,
      config,
      buyerUser,
      buyerFallbackId: meta.buyerId || 'unknown',
      title,
      size: meta.size,
      style: meta.style,
      deliveryFormat: meta.format,
      imageUrl: finalImageUrl,
      imageBlobKey,
      notes,
      staffUser: interaction.user,
    });

    await interaction.channel.send({
      content: meta.buyerId ? `<@${meta.buyerId}>` : undefined,
      embeds: [
        new EmbedBuilder()
          .setColor(COLORS.green)
          .setTitle(`🎉 Order Completed — ${order.orderId}`)
          .setDescription(
            `Your custom map art **${order.title}** is complete and has been posted to \`#showcase\` and our live website!`
          )
          .setImage(order.imageUrl)
          .setFooter({ text: `${SHOP_NAME} • Thank you for your order!` })
          .setTimestamp(),
      ],
    });

    return interaction.editReply({
      content: `✅ Order **${order.orderId}** completed! Synced live to the website (Total orders: **${totalOrders}**).`,
    });
  } catch (err) {
    console.error('[CompleteOrder] Error:', err);
    return interaction.editReply({ content: `❌ Failed to complete order: \`${err.message}\`` });
  }
}

async function handleCloseTicket(interaction) {
  const config = await loadConfig();
  const meta = parseTicketTopic(interaction.channel.topic);
  const allowed =
    isAdminMember(interaction.member, interaction.user.id, config) || meta.buyerId === interaction.user.id;

  if (!allowed) {
    return interaction.reply({
      content: '⛔ Only Owner / Admin staff or the ticket buyer can close this ticket.',
      flags: MessageFlags.Ephemeral,
    });
  }

  return interaction.reply({
    content: '⚠️ Are you sure you want to close and delete this ticket channel in 5 seconds?',
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('ticket_close_confirm')
          .setLabel('Confirm Close')
          .setStyle(ButtonStyle.Danger)
          .setEmoji('🗑️'),
        new ButtonBuilder()
          .setCustomId('ticket_close_cancel')
          .setLabel('Cancel')
          .setStyle(ButtonStyle.Secondary)
      ),
    ],
    flags: MessageFlags.Ephemeral,
  });
}

async function handleCloseConfirm(interaction) {
  const config = await loadConfig();
  const channel = interaction.channel;
  const meta = parseTicketTopic(channel.topic);
  const allowed =
    isAdminMember(interaction.member, interaction.user.id, config) || meta.buyerId === interaction.user.id;

  if (!allowed) {
    return interaction.update({ content: '⛔ Not authorized.', components: [] });
  }

  await interaction.update({ content: '🗑️ Closing ticket in 5 seconds...', components: [] });

  await channel
    .send({
      embeds: [
        new EmbedBuilder()
          .setColor(COLORS.darkRed)
          .setDescription(`🔒 Ticket closed by <@${interaction.user.id}>. Deleting in **5 seconds**.`)
          .setTimestamp(),
      ],
    })
    .catch(() => {});

  await logToOrderLogs(
    interaction.guild,
    config,
    new EmbedBuilder()
      .setColor(COLORS.darkRed)
      .setTitle(`🔒 Ticket Closed • #${channel.name}`)
      .addFields(
        { name: 'Closed By', value: `<@${interaction.user.id}> (\`@${interaction.user.username}\`)`, inline: true },
        { name: 'Buyer', value: meta.buyerId ? `<@${meta.buyerId}>` : 'Unknown', inline: true }
      )
      .setTimestamp()
  );

  setTimeout(() => {
    channel.delete(`Ticket closed by ${interaction.user.tag}`).catch((err) => {
      console.warn('[Ticket] Failed to delete channel:', err.message);
    });
  }, 5000);
}

// ---------------------------------------------------------------------------
// Temporary Private Voice Channels (Join to Create)
// ---------------------------------------------------------------------------
client.on(Events.VoiceStateUpdate, async (oldState, newState) => {
  try {
    const guild = newState.guild || oldState.guild;
    if (!guild) return;

    const config = await loadConfig();
    const { voiceCategoryId, generalVcId, privateVcId, createVcId } = config.channels || {};
    if (!voiceCategoryId) return;

    // 1. User joined ➕・create-vc -> spawn a private locked VC and move them in
    if (newState.channelId && createVcId && newState.channelId === createVcId && newState.member) {
      const member = newState.member;
      const safeName = String(member.displayName || member.user.username || 'user')
        .replace(/[^a-zA-Z0-9 _-]/g, '')
        .trim()
        .slice(0, 20) || 'user';

      const overwrites = [
        {
          id: guild.roles.everyone.id,
          allow: [PermissionFlagsBits.ViewChannel],
          deny: [PermissionFlagsBits.Connect],
        },
        {
          id: member.id,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.Connect,
            PermissionFlagsBits.Speak,
            PermissionFlagsBits.Stream,
            PermissionFlagsBits.ManageChannels,
            PermissionFlagsBits.MoveMembers,
            PermissionFlagsBits.MuteMembers,
            PermissionFlagsBits.DeafenMembers,
          ],
        },
        {
          id: client.user.id,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.Connect,
            PermissionFlagsBits.Speak,
            PermissionFlagsBits.ManageChannels,
            PermissionFlagsBits.MoveMembers,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.EmbedLinks,
          ],
        },
      ];

      if (config.roles.adminRoleId && guild.roles.cache.has(config.roles.adminRoleId)) {
        overwrites.push({
          id: config.roles.adminRoleId,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.Connect,
            PermissionFlagsBits.Speak,
            PermissionFlagsBits.Stream,
            PermissionFlagsBits.MoveMembers,
            PermissionFlagsBits.ManageChannels,
          ],
        });
      }

      const tempVc = await guild.channels.create({
        name: `🔒・${safeName}'s vc`,
        type: ChannelType.GuildVoice,
        parent: voiceCategoryId,
        permissionOverwrites: overwrites,
        reason: `Temporary private VC created for ${member.user.tag}`,
      });

      await member.voice.setChannel(tempVc, 'Moved to personal private voice channel').catch(() => {});

      const vcEmbed = new EmbedBuilder()
        .setColor(0xff1f3d)
        .setTitle('🔒 Your Private Voice Channel')
        .setDescription(
          `Welcome <@${member.id}>! This room is currently **locked** so only you and staff can join.\n\n` +
            'Use the buttons below to **Unlock/Lock**, **Hide/Show**, or **Delete** this VC.\n' +
            'It will also **auto-delete** automatically once everyone leaves.'
        )
        .setFooter({ text: `${SHOP_NAME} • Voice Lounge` })
        .setTimestamp();

      await tempVc
        .send({ embeds: [vcEmbed], components: [buildTempVcControls(member.id, { isLocked: true, isHidden: false })] })
        .catch(() => {});
    }

    // 2. Delete empty temporary VC when the last person leaves
    const leftChannel = oldState.channel;
    if (
      leftChannel &&
      leftChannel.type === ChannelType.GuildVoice &&
      leftChannel.parentId === voiceCategoryId &&
      leftChannel.id !== generalVcId &&
      leftChannel.id !== privateVcId &&
      leftChannel.id !== createVcId &&
      leftChannel.members.size === 0
    ) {
      await leftChannel.delete('Temporary voice channel is empty').catch(() => {});
    }
  } catch (err) {
    console.warn('[Voice] VoiceStateUpdate error:', err.message);
  }
});

async function handleTempVcButton(interaction) {
  const [action, ownerId] = interaction.customId.split(':');
  const config = await loadConfig();
  const channel = interaction.channel;

  if (!channel || channel.type !== ChannelType.GuildVoice) {
    return interaction.reply({
      content: '⚠️ This button only works inside your temporary voice channel.',
      flags: MessageFlags.Ephemeral,
    });
  }

  const allowed = interaction.user.id === ownerId || isAdminMember(interaction.member, interaction.user.id, config);
  if (!allowed) {
    return interaction.reply({
      content: '⛔ Only the creator of this voice channel (or staff) can control it.',
      flags: MessageFlags.Ephemeral,
    });
  }

  const everyoneOverwrite = channel.permissionOverwrites.cache.get(interaction.guild.roles.everyone.id);
  const currentlyLocked = everyoneOverwrite ? everyoneOverwrite.deny.has(PermissionFlagsBits.Connect) : true;
  const currentlyHidden = everyoneOverwrite ? everyoneOverwrite.deny.has(PermissionFlagsBits.ViewChannel) : false;

  if (action === 'vc_delete') {
    await interaction.reply({ content: '🗑️ Deleting voice channel...', flags: MessageFlags.Ephemeral });
    return channel.delete(`Deleted by ${interaction.user.tag}`).catch(() => {});
  }

  let nextLocked = currentlyLocked;
  let nextHidden = currentlyHidden;

  if (action === 'vc_toggle_lock') {
    nextLocked = !currentlyLocked;
    await channel.permissionOverwrites.edit(interaction.guild.roles.everyone.id, {
      Connect: nextLocked ? false : true,
    });
    const baseName = channel.name.replace(/^[🔒🔓]・/, '');
    await channel.edit({ name: `${nextLocked ? '🔒' : '🔓'}・${baseName}` }).catch(() => {});
  } else if (action === 'vc_toggle_hide') {
    nextHidden = !currentlyHidden;
    await channel.permissionOverwrites.edit(interaction.guild.roles.everyone.id, {
      ViewChannel: nextHidden ? false : true,
    });
  }

  await interaction.update({
    components: [buildTempVcControls(ownerId, { isLocked: nextLocked, isHidden: nextHidden })],
  });

  await interaction.followUp({
    content:
      action === 'vc_toggle_lock'
        ? nextLocked
          ? '🔒 Voice channel is now **Locked**.'
          : '🔓 Voice channel is now **Unlocked** — anyone can join!'
        : nextHidden
          ? '🙈 Voice channel is now **Hidden** from `@everyone`.'
          : '👁️ Voice channel is now **Visible** to `@everyone`.',
    flags: MessageFlags.Ephemeral,
  });
}

// ---------------------------------------------------------------------------
// Interaction Router
// ---------------------------------------------------------------------------
client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (interaction.isChatInputCommand()) {
      if (interaction.commandName === 'setup') return await handleSetupCommand(interaction);
      if (interaction.commandName === 'addorder') return await handleAddOrderCommand(interaction);
      if (interaction.commandName === 'deleteorder') return await handleDeleteOrderCommand(interaction);
      if (interaction.commandName === 'listorders') return await handleListOrdersCommand(interaction);
      if (interaction.commandName === 'getlink') return await handleGetLinkCommand(interaction);
      if (interaction.commandName === 'attach') return await handleAttachCommand(interaction);
      if (interaction.commandName === 'announce') return await handleAnnounceCommand(interaction);
      if (interaction.commandName === 'rebrand') return await handleRebrandCommand(interaction);
    } else if (interaction.isButton()) {
      if (
        interaction.customId.startsWith('vc_toggle_lock:') ||
        interaction.customId.startsWith('vc_toggle_hide:') ||
        interaction.customId.startsWith('vc_delete:')
      ) {
        return await handleTempVcButton(interaction);
      }
      if (interaction.customId === 'open_order_modal') return await handleOpenOrderModal(interaction);
      if (interaction.customId === 'ticket_attach_image') return await handleTicketAttachButton(interaction);
      if (interaction.customId === 'ticket_claim') return await handleClaimTicket(interaction);
      if (interaction.customId === 'ticket_complete') return await handleCompleteButton(interaction);
      if (interaction.customId === 'ticket_close') return await handleCloseTicket(interaction);
      if (interaction.customId === 'ticket_close_confirm') return await handleCloseConfirm(interaction);
      if (interaction.customId === 'ticket_close_cancel') {
        return await interaction.update({ content: 'Ticket close cancelled.', components: [] });
      }
    } else if (interaction.isModalSubmit()) {
      if (interaction.customId === 'order_ticket_modal') return await handleOrderModalSubmit(interaction);
      if (interaction.customId === 'complete_order_modal') return await handleCompleteModalSubmit(interaction);
      if (interaction.customId === 'ticket_attach_modal') return await handleTicketAttachModalSubmit(interaction);
    }
  } catch (err) {
    console.error('[Interaction] Unhandled error:', err);
    const payload = { content: '❌ Something went wrong.', flags: MessageFlags.Ephemeral };
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp(payload).catch(() => {});
    } else {
      await interaction.reply(payload).catch(() => {});
    }
  }
});

// ---------------------------------------------------------------------------
// Graceful Shutdown (Vercel Daemons SIGTERM)
// ---------------------------------------------------------------------------
async function shutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`[Daemon] Received ${signal}; shutting down gracefully...`);
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  await writeHeartbeat(false);
  try {
    await client.destroy();
  } catch {
    // Ignore
  }
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

process.on('unhandledRejection', (reason) => {
  console.error('[Daemon] Unhandled Rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[Daemon] Uncaught Exception:', err);
});

if (!DISCORD_TOKEN) {
  console.error('[Daemon] DISCORD_TOKEN is missing. Exiting.');
  process.exit(1);
}

client.login(DISCORD_TOKEN).catch((err) => {
  console.error('[Daemon] Failed to login to Discord:', err.message);
  process.exit(1);
});
