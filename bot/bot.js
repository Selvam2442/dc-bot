'use strict';

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const { get, put } = require('@vercel/blob');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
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
const TARGET_BOT_NAME = "selvam's slave";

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

async function readBlobJson(key) {
  if (!HAS_BLOB) return null;
  try {
    const res = await get(key, { access: 'private', useCache: false });
    if (!res || res.statusCode !== 200 || !res.stream) return null;
    const text = await new Response(res.stream).text();
    if (!text.trim()) return null;
    return JSON.parse(text);
  } catch (err) {
    console.warn(`[Blob] Failed to read ${key}:`, err.message);
    return null;
  }
}

async function writeBlobJson(key, data) {
  if (!HAS_BLOB) return;
  await put(key, JSON.stringify(data, null, 2), {
    access: 'private',
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: 'application/json',
  });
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
  return {
    totalOrders: Number(base.totalOrders) || 0,
    orders: Array.isArray(base.orders) ? base.orders : [],
  };
}

async function loadConfig() {
  if (HAS_BLOB) {
    const remote = await readBlobJson(BLOB_CONFIG_KEY);
    if (remote) {
      memoryConfig = mergeConfig(remote);
      return memoryConfig;
    }
    const seed = mergeConfig(readSeedJson(SEED_CONFIG_PATH, DEFAULT_CONFIG));
    memoryConfig = seed;
    await writeBlobJson(BLOB_CONFIG_KEY, seed).catch((err) => {
      console.warn('[Blob] Could not seed config.json:', err.message);
    });
    return seed;
  }
  if (!memoryConfig) {
    memoryConfig = mergeConfig(readSeedJson(SEED_CONFIG_PATH, DEFAULT_CONFIG));
  }
  return memoryConfig;
}

async function saveConfig(config) {
  memoryConfig = mergeConfig(config);
  if (HAS_BLOB) {
    await writeBlobJson(BLOB_CONFIG_KEY, memoryConfig);
  }
}

async function loadOrders() {
  if (HAS_BLOB) {
    const remote = await readBlobJson(BLOB_ORDERS_KEY);
    if (remote) {
      memoryOrders = mergeOrders(remote);
      return memoryOrders;
    }
    const seed = mergeOrders(readSeedJson(SEED_ORDERS_PATH, DEFAULT_ORDERS));
    memoryOrders = seed;
    await writeBlobJson(BLOB_ORDERS_KEY, seed).catch((err) => {
      console.warn('[Blob] Could not seed orders.json:', err.message);
    });
    return seed;
  }
  if (!memoryOrders) {
    memoryOrders = mergeOrders(readSeedJson(SEED_ORDERS_PATH, DEFAULT_ORDERS));
  }
  return memoryOrders;
}

async function saveOrders(ordersData) {
  memoryOrders = mergeOrders(ordersData);
  if (HAS_BLOB) {
    await writeBlobJson(BLOB_ORDERS_KEY, memoryOrders);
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
  const result = { buyerId: null, size: 'Custom', style: 'Custom', format: 'Custom', ticket: null };
  if (!topic || typeof topic !== 'string') return result;

  for (const part of topic.split('|').map((p) => p.trim())) {
    const idx = part.indexOf(':');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim().toLowerCase();
    const val = part.slice(idx + 1).trim();
    if (key === 'buyerid' && /^\d{15,22}$/.test(val)) result.buyerId = val;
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
    return (
      guild.channels.cache.find(
        (ch) => ch.name.toLowerCase() === fallbackName.toLowerCase() && ch.isTextBased()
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

async function recordCompletedOrder({
  guild,
  config,
  buyerUser,
  buyerFallbackId,
  title,
  size,
  style,
  deliveryFormat,
  imageUrl,
  notes,
  staffUser,
}) {
  const ordersData = await loadOrders();
  const nextNumber = ordersData.totalOrders + 1;
  const orderId = formatOrderId(nextNumber);
  const completedAt = new Date().toISOString();
  const buyer = getBuyerSnapshot(buyerUser, buyerFallbackId);

  const newOrder = {
    orderId,
    title: String(title).trim(),
    size: String(size || 'Custom').trim(),
    style: String(style || 'Custom').trim(),
    deliveryFormat: String(deliveryFormat || 'Custom').trim(),
    imageUrl: String(imageUrl).trim(),
    notes: notes ? String(notes).trim() : '',
    completedAt,
    buyer,
  };

  ordersData.totalOrders = nextNumber;
  ordersData.orders.unshift(newOrder);
  await saveOrders(ordersData);

  if (guild && config.roles.vipRoleId && buyer.id && /^\d{15,22}$/.test(buyer.id)) {
    try {
      const buyerMember = await guild.members.fetch(buyer.id);
      if (buyerMember && !buyerMember.roles.cache.has(config.roles.vipRoleId)) {
        await buyerMember.roles.add(config.roles.vipRoleId, `Completed order ${orderId}`);
      }
    } catch (err) {
      console.warn(`[VIP Role] Could not assign VIP Client role:`, err.message);
    }
  }

  const buyerMention = /^\d{15,22}$/.test(buyer.id) ? `<@${buyer.id}>` : buyer.displayName;
  const showcaseEmbed = new EmbedBuilder()
    .setColor(COLORS.red)
    .setTitle(`🖼️ ${newOrder.title}`)
    .setDescription(`Another custom Minecraft map art piece completed for ${buyerMention} (**@${buyer.username}**)!`)
    .addFields(
      { name: 'Order ID', value: `\`${newOrder.orderId}\``, inline: true },
      { name: 'Map Size', value: `\`${newOrder.size}\``, inline: true },
      { name: 'Style', value: `\`${newOrder.style}\``, inline: true },
      { name: 'Delivery', value: `\`${newOrder.deliveryFormat}\``, inline: true },
      { name: 'Client', value: `${buyerMention} (\`@${buyer.username}\`)`, inline: true },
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
        content: /^\d{15,22}$/.test(buyer.id) ? `🎉 Completed commission for <@${buyer.id}>!` : undefined,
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
      { name: 'Buyer', value: `${buyerMention} (\`@${buyer.username}\`)`, inline: true },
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
    .setDescription('Manually add a completed map art order to #showcase and the website.')
    .setDMPermission(false)
    .addUserOption((opt) =>
      opt.setName('buyer').setDescription('Discord user who purchased the map art').setRequired(true)
    )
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
    .addStringOption((opt) =>
      opt.setName('image_url').setDescription('Direct http/https link to finished map art image').setRequired(true)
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
];

// ---------------------------------------------------------------------------
// Discord Client Setup
// ---------------------------------------------------------------------------
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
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

client.once(Events.ClientReady, async (readyClient) => {
  console.log(`[Daemon] Logged in as ${readyClient.user.tag} (${readyClient.user.id})`);
  console.log(`[Storage] Vercel Blob enabled: ${HAS_BLOB}`);

  try {
    readyClient.user.setActivity(`Custom Map Art • ${SHOP_NAME}`, { type: 3 });
  } catch {
    // Non-fatal
  }

  // Ensure initial state is seeded in Vercel Blob
  await Promise.all([loadConfig(), loadOrders()]);
  await writeHeartbeat(true);

  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = setInterval(() => {
    if (!isShuttingDown && client.isReady()) {
      writeHeartbeat(true);
    }
  }, 60000);

  await applyBotIdentity();
  await registerSlashCommands();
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
    .setColor(COLORS.red)
    .setTitle(`Welcome to ${SHOP_NAME}!`)
    .setDescription(
      `Hey ${member}, welcome to the official **${SHOP_NAME}** custom Minecraft map art studio.\n\n` +
        `You are member **#${member.guild.memberCount}**.\n\n` +
        `• Read our guidelines in ${rulesRef}\n` +
        `• Browse completed pieces in ${showcaseRef}\n` +
        `• Ready to commission your own map art? Open a ticket in ${orderRef}`
    )
    .setThumbnail(member.user.displayAvatarURL({ extension: 'png', size: 256 }))
    .setFooter({ text: `${SHOP_NAME} • Member #${member.guild.memberCount}` })
    .setTimestamp();

  await welcomeChannel
    .send({ content: `Welcome ${member}!`, embeds: [welcomeEmbed] })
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

async function handleAddOrderCommand(interaction) {
  const config = await loadConfig();
  if (!isAdminMember(interaction.member, interaction.user.id, config)) {
    return interaction.reply({
      content: '⛔ Unauthorized. Only Owner / Admin staff can use `/addorder`.',
      flags: MessageFlags.Ephemeral,
    });
  }

  const buyerUser = interaction.options.getUser('buyer', true);
  const title = interaction.options.getString('title', true);
  const size = interaction.options.getString('size', true);
  const style = interaction.options.getString('style', true);
  const imageUrl = interaction.options.getString('image_url', true).trim();
  const deliveryFormat = interaction.options.getString('delivery_format') || 'Custom';
  const notes = interaction.options.getString('notes') || '';

  if (!isHttpUrl(imageUrl)) {
    return interaction.reply({
      content: '❌ Please provide a valid `http://` or `https://` image URL.',
      flags: MessageFlags.Ephemeral,
    });
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    const { order, totalOrders } = await recordCompletedOrder({
      guild: interaction.guild,
      config,
      buyerUser,
      buyerFallbackId: buyerUser.id,
      title,
      size,
      style,
      deliveryFormat,
      imageUrl,
      notes,
      staffUser: interaction.user,
    });

    return interaction.editReply({
      content:
        `✅ Added order **${order.orderId}** — *${order.title}* for <@${buyerUser.id}>.\n` +
        `• Synced live to the website (Total completed orders: **${totalOrders}**).`,
    });
  } catch (err) {
    console.error('[AddOrder] Error:', err);
    return interaction.editReply({ content: `❌ Failed to add order: \`${err.message}\`` });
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
    .setTitle(`New ${SHOP_NAME} Order`.slice(0, 45));

  modal.addComponents(
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('map_size')
        .setLabel('Map Size')
        .setStyle(TextInputStyle.Short)
        .setPlaceholder('e.g. 1x1, 2x2, 3x2, 4x3')
        .setRequired(true)
        .setMaxLength(40)
    ),
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('map_style')
        .setLabel('Style (Flat or Staircase)')
        .setStyle(TextInputStyle.Short)
        .setPlaceholder('Flat or Staircase')
        .setRequired(true)
        .setMaxLength(30)
    ),
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('delivery_format')
        .setLabel('Delivery Format')
        .setStyle(TextInputStyle.Short)
        .setPlaceholder('In-game, .litematic, .nbt, or world download')
        .setRequired(true)
        .setMaxLength(60)
    ),
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('ref_notes')
        .setLabel('Reference Image Link & Notes')
        .setStyle(TextInputStyle.Paragraph)
        .setPlaceholder('Paste an image URL plus any colors, framing, or deadline notes.')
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

  const mapSize = interaction.fields.getTextInputValue('map_size').trim();
  const mapStyle = interaction.fields.getTextInputValue('map_style').trim();
  const deliveryFormat = interaction.fields.getTextInputValue('delivery_format').trim();
  const refNotes = interaction.fields.getTextInputValue('ref_notes').trim();
  const refUrl = extractFirstUrl(refNotes);

  config.ticketCounter = (Number(config.ticketCounter) || 0) + 1;
  const ticketNum = String(config.ticketCounter).padStart(4, '0');
  await saveConfig(config);

  const channelName = `order-${ticketNum}-${sanitizeChannelSlug(interaction.user.username)}`;
  const topic = [
    `buyerId:${interaction.user.id}`,
    `size:${sanitizeTopicField(mapSize, 40)}`,
    `style:${sanitizeTopicField(mapStyle, 30)}`,
    `format:${sanitizeTopicField(deliveryFormat, 60)}`,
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
      (c) => c.type === ChannelType.GuildCategory && c.name.toUpperCase() === 'ACTIVE ORDERS'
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
        { name: 'Map Size', value: `\`${mapSize}\``, inline: true },
        { name: 'Style', value: `\`${mapStyle}\``, inline: true },
        { name: 'Delivery Format', value: `\`${deliveryFormat}\``, inline: true },
        {
          name: 'Reference Link & Notes',
          value: refNotes ? refNotes.slice(0, 1024) : '_No additional notes provided._',
          inline: false,
        }
      )
      .setFooter({ text: `${SHOP_NAME} • Buyer ID: ${interaction.user.id}` })
      .setTimestamp();

    if (refUrl) summaryEmbed.setImage(refUrl);

    const adminPing = config.roles.adminRoleId ? `<@&${config.roles.adminRoleId}>` : '';
    await ticketChannel.send({
      content: adminPing ? `${adminPing} • New order from <@${interaction.user.id}>` : `New order from <@${interaction.user.id}>`,
      embeds: [summaryEmbed],
      components: [buildTicketActionRow()],
    });

    await logToOrderLogs(
      guild,
      config,
      new EmbedBuilder()
        .setColor(COLORS.blue)
        .setTitle(`🆕 Ticket Opened • #${ticketNum}`)
        .addFields(
          { name: 'Channel', value: `<#${ticketChannel.id}>`, inline: true },
          { name: 'Buyer', value: `<@${interaction.user.id}> (\`@${interaction.user.username}\`)`, inline: true },
          { name: 'Size / Style', value: `${mapSize} • ${mapStyle}`, inline: true },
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
    .setTitle('Mark Order Complete & Showcase');

  modal.addComponents(
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('artwork_title')
        .setLabel('Artwork Title')
        .setStyle(TextInputStyle.Short)
        .setPlaceholder('e.g. Cyberpunk Samurai Portrait')
        .setRequired(true)
        .setMaxLength(100)
    ),
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('finished_image_url')
        .setLabel('Finished Image URL (http/https)')
        .setStyle(TextInputStyle.Short)
        .setPlaceholder('https://...')
        .setRequired(true)
        .setMaxLength(500)
    ),
    new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('completion_notes')
        .setLabel('Optional Notes')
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
  const imageUrl = interaction.fields.getTextInputValue('finished_image_url').trim();
  const notes = interaction.fields.getTextInputValue('completion_notes').trim();

  if (!isHttpUrl(imageUrl)) {
    return interaction.reply({
      content: '❌ Please enter a valid `http://` or `https://` URL.',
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
    const { order, totalOrders } = await recordCompletedOrder({
      guild: interaction.guild,
      config,
      buyerUser,
      buyerFallbackId: meta.buyerId || 'unknown',
      title,
      size: meta.size,
      style: meta.style,
      deliveryFormat: meta.format,
      imageUrl,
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
// Interaction Router
// ---------------------------------------------------------------------------
client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (interaction.isChatInputCommand()) {
      if (interaction.commandName === 'setup') return await handleSetupCommand(interaction);
      if (interaction.commandName === 'addorder') return await handleAddOrderCommand(interaction);
      if (interaction.commandName === 'announce') return await handleAnnounceCommand(interaction);
    } else if (interaction.isButton()) {
      if (interaction.customId === 'open_order_modal') return await handleOpenOrderModal(interaction);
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
