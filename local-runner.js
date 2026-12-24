'use strict';

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const express = require('express');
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
const CONFIG_PATH = path.join(ROOT_DIR, 'config.json');
const ORDERS_PATH = path.join(ROOT_DIR, 'orders.json');
const AVATAR_PATH = path.join(ROOT_DIR, 'assets', 'bot-avatar.png');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

const DISCORD_TOKEN = (process.env.DISCORD_TOKEN || '').trim();
const CLIENT_ID = (process.env.CLIENT_ID || '').trim();
const GUILD_ID = (process.env.GUILD_ID || '').trim();
const OWNER_ID = (process.env.OWNER_ID || '').trim();
const DISCORD_INVITE_URL = (process.env.DISCORD_INVITE_URL || '').trim();
const PORT = Number(process.env.PORT) || 3000;
const SHOP_NAME = (process.env.SHOP_NAME || 'Artist Selvam').trim();
const TARGET_BOT_NAME = "selvam's slave";

const COLORS = {
  red: 0xe50914,
  darkRed: 0x991b1b,
  obsidian: 0x111114,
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
// Local JSON Persistence Helpers (Atomic Writes)
// ---------------------------------------------------------------------------
function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) {
      writeJsonAtomic(filePath, fallback);
      return JSON.parse(JSON.stringify(fallback));
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) {
      return JSON.parse(JSON.stringify(fallback));
    }
    return JSON.parse(raw);
  } catch (err) {
    console.error(`[Storage] Failed to read ${path.basename(filePath)}:`, err.message);
    return JSON.parse(JSON.stringify(fallback));
  }
}

function writeJsonAtomic(filePath, data) {
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function loadConfig() {
  const loaded = readJsonSafe(CONFIG_PATH, DEFAULT_CONFIG);
  return {
    ...DEFAULT_CONFIG,
    ...loaded,
    roles: { ...DEFAULT_CONFIG.roles, ...(loaded.roles || {}) },
    channels: { ...DEFAULT_CONFIG.channels, ...(loaded.channels || {}) },
  };
}

function saveConfig(config) {
  writeJsonAtomic(CONFIG_PATH, config);
}

function loadOrders() {
  const loaded = readJsonSafe(ORDERS_PATH, DEFAULT_ORDERS);
  return {
    totalOrders: Number(loaded.totalOrders) || 0,
    orders: Array.isArray(loaded.orders) ? loaded.orders : [],
  };
}

function saveOrders(ordersData) {
  writeJsonAtomic(ORDERS_PATH, ordersData);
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
  if (match && isHttpUrl(match[0])) {
    return match[0];
  }
  return null;
}

function sanitizeTopicField(value, maxLen = 120) {
  return String(value || 'Not specified')
    .replace(/\|/g, '/')
    .replace(/\r?\n/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function parseTicketTopic(topic) {
  const result = {
    buyerId: null,
    size: 'Custom',
    style: 'Custom',
    format: 'Custom',
    ticket: null,
  };
  if (!topic || typeof topic !== 'string') return result;

  const parts = topic.split('|').map((p) => p.trim());
  for (const part of parts) {
    const colonIdx = part.indexOf(':');
    if (colonIdx === -1) continue;
    const key = part.slice(0, colonIdx).trim().toLowerCase();
    const val = part.slice(colonIdx + 1).trim();
    if (key === 'buyerid' && /^\d{15,22}$/.test(val)) result.buyerId = val;
    else if (key === 'size' && val) result.size = val;
    else if (key === 'style' && val) result.style = val;
    else if (key === 'format' && val) result.format = val;
    else if (key === 'ticket' && val) result.ticket = val;
  }

  if (!result.buyerId) {
    const fallbackMatch = topic.match(/buyerId:(\d{15,22})/i);
    if (fallbackMatch) result.buyerId = fallbackMatch[1];
  }

  return result;
}

function formatOrderId(num) {
  return `AS-${String(num).padStart(4, '0')}`;
}

function sanitizeChannelSlug(name) {
  return String(name || 'client')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 24) || 'client';
}

function isOwner(userId) {
  return Boolean(OWNER_ID) && userId === OWNER_ID;
}

function isAdminMember(member, userId, config) {
  if (isOwner(userId)) return true;
  if (!member) return false;
  if (member.permissions && member.permissions.has(PermissionFlagsBits.Administrator)) {
    return true;
  }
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
      // Fall through to name lookup
    }
  }
  if (fallbackName) {
    const byName = guild.channels.cache.find(
      (ch) => ch.name.toLowerCase() === fallbackName.toLowerCase() && ch.isTextBased()
    );
    if (byName) return byName;
  }
  return null;
}

async function logToOrderLogs(guild, config, embed) {
  try {
    const logsChannel = await resolveTextChannel(guild, config.channels.orderLogsId, 'order-logs');
    if (logsChannel) {
      await logsChannel.send({ embeds: [embed] });
    }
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
  const ordersData = loadOrders();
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
  saveOrders(ordersData);

  // Assign VIP Client role if available (best-effort)
  if (guild && config.roles.vipRoleId && buyer.id && /^\d{15,22}$/.test(buyer.id)) {
    try {
      const buyerMember = await guild.members.fetch(buyer.id);
      if (buyerMember && !buyerMember.roles.cache.has(config.roles.vipRoleId)) {
        await buyerMember.roles.add(config.roles.vipRoleId, `Completed order ${orderId}`);
      }
    } catch (err) {
      console.warn(`[VIP Role] Could not assign VIP Client role to ${buyer.id}:`, err.message);
    }
  }

  // Post showcase embed to #showcase
  const showcaseEmbed = new EmbedBuilder()
    .setColor(COLORS.red)
    .setTitle(`🖼️ ${newOrder.title}`)
    .setDescription(
      `Another custom Minecraft map art piece completed for ${
        /^\d{15,22}$/.test(buyer.id) ? `<@${buyer.id}>` : buyer.displayName
      } (**@${buyer.username}**)!`
    )
    .addFields(
      { name: 'Order ID', value: `\`${newOrder.orderId}\``, inline: true },
      { name: 'Map Size', value: `\`${newOrder.size}\``, inline: true },
      { name: 'Style', value: `\`${newOrder.style}\``, inline: true },
      { name: 'Delivery', value: `\`${newOrder.deliveryFormat}\``, inline: true },
      {
        name: 'Client',
        value: `${/^\d{15,22}$/.test(buyer.id) ? `<@${buyer.id}>` : buyer.displayName} (\`@${buyer.username}\`)`,
        inline: true,
      },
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
    try {
      await showcaseChannel.send({
        content: /^\d{15,22}$/.test(buyer.id) ? `🎉 Completed commission for <@${buyer.id}>!` : undefined,
        embeds: [showcaseEmbed],
      });
    } catch (err) {
      console.error('[Showcase] Failed to post in #showcase:', err.message);
    }
  }

  // Log completion to #order-logs
  const logEmbed = new EmbedBuilder()
    .setColor(COLORS.green)
    .setTitle(`✅ Order Completed • ${newOrder.orderId}`)
    .addFields(
      { name: 'Artwork', value: newOrder.title, inline: true },
      { name: 'Size / Style', value: `${newOrder.size} • ${newOrder.style}`, inline: true },
      { name: 'Delivery', value: newOrder.deliveryFormat, inline: true },
      {
        name: 'Buyer',
        value: `${/^\d{15,22}$/.test(buyer.id) ? `<@${buyer.id}>` : buyer.displayName} (\`@${buyer.username}\`)`,
        inline: true,
      },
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

let isBotOnline = false;

async function registerSlashCommands() {
  if (!DISCORD_TOKEN || !CLIENT_ID) {
    console.warn('[Commands] Skipping slash command registration (missing DISCORD_TOKEN or CLIENT_ID).');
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

  // 1. Safely update bot username if needed
  if (client.user.username !== TARGET_BOT_NAME) {
    try {
      await client.user.setUsername(TARGET_BOT_NAME);
      console.log(`[Identity] Bot username updated to "${TARGET_BOT_NAME}".`);
    } catch (err) {
      console.warn(
        `[Identity] Could not update username to "${TARGET_BOT_NAME}" (rate limit or portal setting): ${err.message}`
      );
    }
  }

  // 2. Apply ./assets/bot-avatar.png once if present and not already applied
  const config = loadConfig();
  if (!config.avatarApplied && fs.existsSync(AVATAR_PATH)) {
    try {
      const avatarBuffer = fs.readFileSync(AVATAR_PATH);
      await client.user.setAvatar(avatarBuffer);
      config.avatarApplied = true;
      saveConfig(config);
      console.log('[Identity] Applied assets/bot-avatar.png as bot avatar (marked avatarApplied: true).');
    } catch (err) {
      console.warn(
        `[Identity] Could not apply assets/bot-avatar.png: ${err.message}. Tip: upload it in the Discord Developer Portal instead.`
      );
    }
  }
}

client.once(Events.ClientReady, async (readyClient) => {
  isBotOnline = true;
  console.log(`[Bot] Logged in as ${readyClient.user.tag} (${readyClient.user.id})`);

  try {
    readyClient.user.setActivity(`Custom Map Art • ${SHOP_NAME}`, { type: 3 }); // Watching
  } catch {
    // Non-fatal
  }

  await applyBotIdentity();
  await registerSlashCommands();
});

client.on(Events.ShardDisconnect, () => {
  isBotOnline = false;
});

client.on(Events.ShardResume, () => {
  isBotOnline = true;
});

// ---------------------------------------------------------------------------
// Welcome System (GuildMemberAdd)
// ---------------------------------------------------------------------------
client.on(Events.GuildMemberAdd, async (member) => {
  const config = loadConfig();

  // Auto-assign Verified Member / Customer role
  if (config.roles.customerRoleId) {
    try {
      await member.roles.add(config.roles.customerRoleId, 'Auto-assigned Verified Member role on join');
    } catch (err) {
      console.warn(`[Welcome] Failed to assign customer role to ${member.user.tag}:`, err.message);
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

  try {
    await welcomeChannel.send({ content: `Welcome ${member}!`, embeds: [welcomeEmbed] });
  } catch (err) {
    console.warn('[Welcome] Could not send welcome message:', err.message);
  }
});

// ---------------------------------------------------------------------------
// Command Handlers
// ---------------------------------------------------------------------------
async function handleSetupCommand(interaction) {
  // Strictly lock to OWNER_ID
  if (!OWNER_ID || interaction.user.id !== OWNER_ID) {
    return interaction.reply({
      content: '⛔ Unauthorized. Only the configured server owner (`OWNER_ID`) can run `/setup`.',
      flags: MessageFlags.Ephemeral,
    });
  }

  const config = loadConfig();

  // Strictly one-time only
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
      content:
        '❌ The bot is missing **Administrator** permission in this server. Please grant it Administrator permissions and run `/setup` again.',
    });
  }

  // 1. Rename guild to SHOP_NAME (best-effort)
  try {
    if (guild.name !== SHOP_NAME) {
      await guild.setName(SHOP_NAME, `${SHOP_NAME} initial setup`);
    }
  } catch (err) {
    warnings.push(`Could not rename server (rate limit or permission): ${err.message}`);
  }

  try {
    // 2. Create Roles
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

    // Try assigning Owner / Admin role to the owner running /setup
    try {
      const ownerMember = await guild.members.fetch(interaction.user.id);
      if (ownerMember) {
        await ownerMember.roles.add(adminRole, 'Initial /setup owner assignment');
      }
    } catch (err) {
      warnings.push(`Could not auto-assign Owner / Admin role to you: ${err.message}`);
    }

    const everyoneId = guild.roles.everyone.id;
    const botId = client.user.id;

    // Permission templates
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
      {
        id: everyoneId,
        deny: [PermissionFlagsBits.ViewChannel],
      },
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

    // 3. Create Categories & Channels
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
      topic: `Welcome to ${SHOP_NAME} — Custom Minecraft Map Art Studio`,
    });

    const rulesChannel = await guild.channels.create({
      name: 'rules',
      type: ChannelType.GuildText,
      parent: infoCategory.id,
      permissionOverwrites: readOnlyOverwrites,
      topic: `Server rules and commissioning guidelines for ${SHOP_NAME}`,
    });

    const pricingChannel = await guild.channels.create({
      name: 'pricing',
      type: ChannelType.GuildText,
      parent: infoCategory.id,
      permissionOverwrites: readOnlyOverwrites,
      topic: `Map art sizing, styles, delivery formats, and pricing info`,
    });

    const showcaseChannel = await guild.channels.create({
      name: 'showcase',
      type: ChannelType.GuildText,
      parent: infoCategory.id,
      permissionOverwrites: readOnlyOverwrites,
      topic: `Verified completed Minecraft map art commissions by ${SHOP_NAME}`,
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
      topic: `Hang out and discuss Minecraft map art with the community!`,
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
      topic: `Click "Create Order Ticket" below to start a custom map art commission`,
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
      topic: `Private staff audit log for ticket open, claim, completion, and close events`,
    });

    // 4. Post clean professional embeds
    const rulesEmbed = new EmbedBuilder()
      .setColor(COLORS.red)
      .setTitle(`📜 ${SHOP_NAME} — Server Rules & Terms`)
      .setDescription(
        'Please follow these rules to keep the community clean, fair, and professional.'
      )
      .addFields(
        {
          name: '1. Be Respectful',
          value: 'Treat all members, clients, and staff with respect. Harassment, hate speech, or toxicity is strictly prohibited.',
        },
        {
          name: '2. No Spam or Self-Promotion',
          value: 'Keep channels on topic. Unsolicited advertisements, invite links, or DM spamming will result in removal.',
        },
        {
          name: '3. Serious Commissions Only',
          value: `Only open a ticket in <#${orderHereChannel.id}> when you are ready to discuss or place a custom map art order.`,
        },
        {
          name: '4. Clear Reference Material',
          value: 'Provide high-resolution reference links, exact map sizes, style (`Flat` / `Staircase`), and preferred delivery format.',
        },
        {
          name: '5. Payment & Revisions',
          value: 'All order terms, delivery timelines, and revisions are confirmed inside your private ticket before work begins.',
        }
      )
      .setFooter({ text: `${SHOP_NAME} • Official Guidelines` })
      .setTimestamp();

    await rulesChannel.send({ embeds: [rulesEmbed] });

    const pricingEmbed = new EmbedBuilder()
      .setColor(COLORS.red)
      .setTitle(`💎 ${SHOP_NAME} — Custom Map Art Pricing Guide`)
      .setDescription(
        'Every piece is handcrafted and optimized for crisp Minecraft map colors. Final quotes depend on complexity, size, and delivery format.'
      )
      .addFields(
        {
          name: '🗺️ Popular Sizes',
          value:
            '• **1×1** (128×128 px) — Icons, logos, portraits\n' +
            '• **2×2** (256×256 px) — Detailed anime, banners, posters\n' +
            '• **3×2 / 4×3** — Widescreen murals & landscapes\n' +
            '• **Custom** — Any grid size tailored to your wall',
          inline: false,
        },
        {
          name: '🎨 Build Styles',
          value:
            '• **Flat** — Clean, fast to build/place, classic palette\n' +
            '• **Staircase** — Expanded shading & highest color accuracy (3× depth)',
          inline: false,
        },
        {
          name: '📦 Delivery Formats',
          value: '• `In-game` placement\n• `.litematic` schematic\n• `.nbt` structure file\n• Full `World Download`',
          inline: false,
        },
        {
          name: '📩 Get an Exact Quote',
          value: `Head to <#${orderHereChannel.id}> and click **Create Order Ticket** to share your reference image and get a quote directly from our team.`,
          inline: false,
        }
      )
      .setFooter({ text: `${SHOP_NAME} • Edit this pricing guide anytime via /announce` })
      .setTimestamp();

    await pricingChannel.send({ embeds: [pricingEmbed] });

    const orderPanelEmbed = new EmbedBuilder()
      .setColor(COLORS.red)
      .setTitle(`🛒 Order Custom Minecraft Map Art`)
      .setDescription(
        `Welcome to the **${SHOP_NAME}** commission desk!\n\n` +
          'Click the button below to open a **private order ticket**. When submitting the form, include:\n' +
          '• **Map Size** (`1x1`, `2x2`, `3x2`, etc.)\n' +
          '• **Style** (`Flat` or `Staircase`)\n' +
          '• **Delivery Format** (`In-game`, `.litematic`, `.nbt`, world download)\n' +
          '• **Reference Image Link & Notes**\n\n' +
          'A private channel will be created exclusively for you and our staff team.'
      )
      .setFooter({ text: `${SHOP_NAME} • Fast Response • Verified Showcase` })
      .setTimestamp();

    const orderPanelRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('open_order_modal')
        .setLabel('Create Order Ticket')
        .setStyle(ButtonStyle.Danger)
        .setEmoji('🎨')
    );

    await orderHereChannel.send({ embeds: [orderPanelEmbed], components: [orderPanelRow] });

    // 5. Persist configuration & permanently lock /setup
    const updatedConfig = {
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
    };
    saveConfig(updatedConfig);

    // Log setup completion
    const setupLogEmbed = new EmbedBuilder()
      .setColor(COLORS.green)
      .setTitle('🚀 Server Setup Completed')
      .setDescription(`One-time \`/setup\` was executed by <@${interaction.user.id}> (\`@${interaction.user.username}\`).`)
      .addFields(
        { name: 'Guild', value: `${guild.name} (\`${guild.id}\`)`, inline: true },
        { name: 'Locked', value: '`setupCompleted: true`', inline: true }
      )
      .setTimestamp();
    await orderLogsChannel.send({ embeds: [setupLogEmbed] }).catch(() => {});

    let summary =
      `✅ **${SHOP_NAME} server setup complete!**\n\n` +
      `• **Roles created:** <@&${adminRole.id}>, <@&${customerRole.id}>, <@&${vipRole.id}>\n` +
      `• **Channels created:** <#${welcomeChannel.id}>, <#${rulesChannel.id}>, <#${pricingChannel.id}>, <#${showcaseChannel.id}>, <#${generalChannel.id}>, <#${orderHereChannel.id}>, <#${orderLogsChannel.id}>\n` +
      `• **Private category:** \`ACTIVE ORDERS\`\n` +
      `• **Lock status:** \`setupCompleted: true\` saved to \`config.json\` (\`/setup\` is now permanently disabled).`;

    if (warnings.length > 0) {
      summary += `\n\n⚠️ **Notes:**\n${warnings.map((w) => `• ${w}`).join('\n')}`;
    }

    return interaction.editReply({ content: summary });
  } catch (err) {
    console.error('[Setup] Error during /setup:', err);
    return interaction.editReply({
      content: `❌ Setup encountered an error: \`${err.message}\`\nNote: \`setupCompleted\` was **not** locked so you can fix the issue and retry.`,
    });
  }
}

async function handleAddOrderCommand(interaction) {
  const config = loadConfig();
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
        `• Posted to showcase & logged to staff logs.\n` +
        `• Synced live to the website (Total completed orders: **${totalOrders}**).`,
    });
  } catch (err) {
    console.error('[AddOrder] Error:', err);
    return interaction.editReply({ content: `❌ Failed to add order: \`${err.message}\`` });
  }
}

async function handleAnnounceCommand(interaction) {
  const config = loadConfig();
  if (!isAdminMember(interaction.member, interaction.user.id, config)) {
    return interaction.reply({
      content: '⛔ Unauthorized. Only Owner / Admin staff can use `/announce`.',
      flags: MessageFlags.Ephemeral,
    });
  }

  const targetChannel = interaction.options.getChannel('channel', true);
  const title = interaction.options.getString('title', true);
  const rawMessage = interaction.options.getString('message', true);
  const pingEveryone = interaction.options.getBoolean('ping_everyone') || false;

  const formattedMessage = rawMessage.replace(/\\n/g, '\n');

  const announceEmbed = new EmbedBuilder()
    .setColor(COLORS.red)
    .setTitle(`📢 ${title}`)
    .setDescription(formattedMessage)
    .setFooter({ text: `${SHOP_NAME} • Announcement by ${interaction.user.username}` })
    .setTimestamp();

  try {
    await targetChannel.send({
      content: pingEveryone ? '@everyone' : undefined,
      embeds: [announceEmbed],
      allowedMentions: pingEveryone ? { parse: ['everyone'] } : { parse: [] },
    });

    return interaction.reply({
      content: `✅ Announcement posted in <#${targetChannel.id}>.`,
      flags: MessageFlags.Ephemeral,
    });
  } catch (err) {
    console.error('[Announce] Error:', err);
    return interaction.reply({
      content: `❌ Could not send announcement to <#${targetChannel.id}>: \`${err.message}\``,
      flags: MessageFlags.Ephemeral,
    });
  }
}

// ---------------------------------------------------------------------------
// Button & Modal Handlers (Custom Order Ticket System)
// ---------------------------------------------------------------------------
async function handleOpenOrderModal(interaction) {
  const modal = new ModalBuilder()
    .setCustomId('order_ticket_modal')
    .setTitle(`New ${SHOP_NAME} Order`.slice(0, 45));

  const sizeInput = new TextInputBuilder()
    .setCustomId('map_size')
    .setLabel('Map Size')
    .setStyle(TextInputStyle.Short)
    .setPlaceholder('e.g. 1x1, 2x2, 3x2, 4x3')
    .setRequired(true)
    .setMaxLength(40);

  const styleInput = new TextInputBuilder()
    .setCustomId('map_style')
    .setLabel('Style (Flat or Staircase)')
    .setStyle(TextInputStyle.Short)
    .setPlaceholder('Flat or Staircase')
    .setRequired(true)
    .setMaxLength(30);

  const formatInput = new TextInputBuilder()
    .setCustomId('delivery_format')
    .setLabel('Delivery Format')
    .setStyle(TextInputStyle.Short)
    .setPlaceholder('In-game, .litematic, .nbt, or world download')
    .setRequired(true)
    .setMaxLength(60);

  const notesInput = new TextInputBuilder()
    .setCustomId('ref_notes')
    .setLabel('Reference Image Link & Notes')
    .setStyle(TextInputStyle.Paragraph)
    .setPlaceholder('Paste an image URL (Discord/Imgur/etc.) plus any colors, framing, or deadline notes.')
    .setRequired(false)
    .setMaxLength(1000);

  modal.addComponents(
    new ActionRowBuilder().addComponents(sizeInput),
    new ActionRowBuilder().addComponents(styleInput),
    new ActionRowBuilder().addComponents(formatInput),
    new ActionRowBuilder().addComponents(notesInput)
  );

  return interaction.showModal(modal);
}

async function handleOrderModalSubmit(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const guild = interaction.guild;
  const config = loadConfig();

  const mapSize = interaction.fields.getTextInputValue('map_size').trim();
  const mapStyle = interaction.fields.getTextInputValue('map_style').trim();
  const deliveryFormat = interaction.fields.getTextInputValue('delivery_format').trim();
  const refNotes = interaction.fields.getTextInputValue('ref_notes').trim();
  const refUrl = extractFirstUrl(refNotes);

  // Increment ticket counter
  config.ticketCounter = (Number(config.ticketCounter) || 0) + 1;
  const ticketNum = String(config.ticketCounter).padStart(4, '0');
  saveConfig(config);

  const slug = sanitizeChannelSlug(interaction.user.username);
  const channelName = `order-${ticketNum}-${slug}`;

  // Store buyer ID and metadata in topic for restart resilience
  const topic = [
    `buyerId:${interaction.user.id}`,
    `size:${sanitizeTopicField(mapSize, 40)}`,
    `style:${sanitizeTopicField(mapStyle, 30)}`,
    `format:${sanitizeTopicField(deliveryFormat, 60)}`,
    `ticket:${ticketNum}`,
  ].join(' | ').slice(0, 1024);

  const permissionOverwrites = [
    {
      id: guild.roles.everyone.id,
      deny: [PermissionFlagsBits.ViewChannel],
    },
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
  if (parentCategoryId && !guild.channels.cache.has(parentCategoryId)) {
    parentCategoryId = null;
  }
  if (!parentCategoryId) {
    const foundCategory = guild.channels.cache.find(
      (c) => c.type === ChannelType.GuildCategory && c.name.toUpperCase() === 'ACTIVE ORDERS'
    );
    if (foundCategory) parentCategoryId = foundCategory.id;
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
        `Thank you for ordering with **${SHOP_NAME}**, <@${interaction.user.id}>!\n` +
          `An admin will review your request and send you a quote shortly.`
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

    if (refUrl) {
      summaryEmbed.setImage(refUrl);
    }

    const adminPing = config.roles.adminRoleId ? `<@&${config.roles.adminRoleId}>` : '';
    const mentionLine = adminPing
      ? `${adminPing} • New order from <@${interaction.user.id}>`
      : `New order from <@${interaction.user.id}>`;

    await ticketChannel.send({
      content: mentionLine,
      embeds: [summaryEmbed],
      components: [buildTicketActionRow()],
    });

    // Log ticket creation to #order-logs
    const logEmbed = new EmbedBuilder()
      .setColor(COLORS.blue)
      .setTitle(`🆕 Ticket Opened • #${ticketNum}`)
      .addFields(
        { name: 'Channel', value: `<#${ticketChannel.id}>`, inline: true },
        { name: 'Buyer', value: `<@${interaction.user.id}> (\`@${interaction.user.username}\`)`, inline: true },
        { name: 'Size / Style', value: `${mapSize} • ${mapStyle}`, inline: true },
        { name: 'Delivery Format', value: deliveryFormat, inline: true }
      )
      .setTimestamp();
    await logToOrderLogs(guild, config, logEmbed);

    return interaction.editReply({
      content: `✅ Your private order ticket has been created: <#${ticketChannel.id}>`,
    });
  } catch (err) {
    console.error('[Ticket] Failed to create order channel:', err);
    return interaction.editReply({
      content: `❌ Could not create your ticket channel: \`${err.message}\``,
    });
  }
}

async function handleClaimTicket(interaction) {
  const config = loadConfig();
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
    // Fallback if message cannot be edited
    await interaction.deferUpdate().catch(() => {});
  }

  const claimEmbed = new EmbedBuilder()
    .setColor(COLORS.blue)
    .setDescription(`🙋 This order ticket has been claimed by <@${interaction.user.id}> (\`@${interaction.user.username}\`).`)
    .setTimestamp();

  await interaction.channel.send({ embeds: [claimEmbed] });

  const logEmbed = new EmbedBuilder()
    .setColor(COLORS.blue)
    .setTitle('🙋 Ticket Claimed')
    .addFields(
      { name: 'Channel', value: `<#${interaction.channel.id}>`, inline: true },
      { name: 'Claimed By', value: `<@${interaction.user.id}> (\`@${interaction.user.username}\`)`, inline: true }
    )
    .setTimestamp();
  await logToOrderLogs(interaction.guild, config, logEmbed);
}

async function handleCompleteButton(interaction) {
  const config = loadConfig();
  if (!isAdminMember(interaction.member, interaction.user.id, config)) {
    return interaction.reply({
      content: '⛔ Only Owner / Admin staff can mark an order complete.',
      flags: MessageFlags.Ephemeral,
    });
  }

  const meta = parseTicketTopic(interaction.channel.topic);
  if (!meta.buyerId) {
    return interaction.reply({
      content: '⚠️ Could not find the buyer ID in this channel topic. Make sure you are inside an active order ticket (or use `/addorder`).',
      flags: MessageFlags.Ephemeral,
    });
  }

  const modal = new ModalBuilder()
    .setCustomId('complete_order_modal')
    .setTitle('Mark Order Complete & Showcase');

  const titleInput = new TextInputBuilder()
    .setCustomId('artwork_title')
    .setLabel('Artwork Title')
    .setStyle(TextInputStyle.Short)
    .setPlaceholder('e.g. Cyberpunk Samurai Portrait')
    .setRequired(true)
    .setMaxLength(100);

  const imageInput = new TextInputBuilder()
    .setCustomId('finished_image_url')
    .setLabel('Finished Image URL (http/https)')
    .setStyle(TextInputStyle.Short)
    .setPlaceholder('https://...')
    .setRequired(true)
    .setMaxLength(500);

  const notesInput = new TextInputBuilder()
    .setCustomId('completion_notes')
    .setLabel('Optional Notes')
    .setStyle(TextInputStyle.Paragraph)
    .setPlaceholder('Any highlights about block count, build time, or custom edits.')
    .setRequired(false)
    .setMaxLength(500);

  modal.addComponents(
    new ActionRowBuilder().addComponents(titleInput),
    new ActionRowBuilder().addComponents(imageInput),
    new ActionRowBuilder().addComponents(notesInput)
  );

  return interaction.showModal(modal);
}

async function handleCompleteModalSubmit(interaction) {
  const config = loadConfig();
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
      content: '❌ Please enter a valid `http://` or `https://` URL for the finished artwork image.',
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

    const doneEmbed = new EmbedBuilder()
      .setColor(COLORS.green)
      .setTitle(`🎉 Order Completed — ${order.orderId}`)
      .setDescription(
        `Your custom map art **${order.title}** is complete and has been posted to \`#showcase\` and our live website!`
      )
      .setImage(order.imageUrl)
      .setFooter({ text: `${SHOP_NAME} • Thank you for your order!` })
      .setTimestamp();

    await interaction.channel.send({
      content: meta.buyerId ? `<@${meta.buyerId}>` : undefined,
      embeds: [doneEmbed],
    });

    return interaction.editReply({
      content:
        `✅ Order **${order.orderId}** (*${order.title}*) completed!\n` +
        `• Saved to \`orders.json\` (Total orders: **${totalOrders}**)\n` +
        `• Posted to showcase, logged to staff logs, and synced live to the website.`,
    });
  } catch (err) {
    console.error('[CompleteOrder] Error:', err);
    return interaction.editReply({ content: `❌ Failed to complete order: \`${err.message}\`` });
  }
}

async function handleCloseTicket(interaction) {
  const config = loadConfig();
  const meta = parseTicketTopic(interaction.channel.topic);
  const allowed = isAdminMember(interaction.member, interaction.user.id, config) || meta.buyerId === interaction.user.id;

  if (!allowed) {
    return interaction.reply({
      content: '⛔ Only Owner / Admin staff or the ticket buyer can close this ticket.',
      flags: MessageFlags.Ephemeral,
    });
  }

  const confirmRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('ticket_close_confirm')
      .setLabel('Confirm Close')
      .setStyle(ButtonStyle.Danger)
      .setEmoji('🗑️'),
    new ButtonBuilder()
      .setCustomId('ticket_close_cancel')
      .setLabel('Cancel')
      .setStyle(ButtonStyle.Secondary)
  );

  return interaction.reply({
    content: '⚠️ Are you sure you want to close and delete this ticket channel in 5 seconds?',
    components: [confirmRow],
    flags: MessageFlags.Ephemeral,
  });
}

async function handleCloseConfirm(interaction) {
  const config = loadConfig();
  const channel = interaction.channel;
  const meta = parseTicketTopic(channel.topic);
  const allowed = isAdminMember(interaction.member, interaction.user.id, config) || meta.buyerId === interaction.user.id;

  if (!allowed) {
    return interaction.update({
      content: '⛔ You are not authorized to close this ticket.',
      components: [],
    });
  }

  await interaction.update({
    content: '🗑️ Closing ticket in 5 seconds...',
    components: [],
  });

  const closeEmbed = new EmbedBuilder()
    .setColor(COLORS.darkRed)
    .setDescription(`🔒 Ticket closed by <@${interaction.user.id}>. This channel will be deleted in **5 seconds**.`)
    .setTimestamp();

  await channel.send({ embeds: [closeEmbed] }).catch(() => {});

  const logEmbed = new EmbedBuilder()
    .setColor(COLORS.darkRed)
    .setTitle(`🔒 Ticket Closed • #${channel.name}`)
    .addFields(
      { name: 'Closed By', value: `<@${interaction.user.id}> (\`@${interaction.user.username}\`)`, inline: true },
      {
        name: 'Buyer',
        value: meta.buyerId ? `<@${meta.buyerId}> (\`${meta.buyerId}\`)` : 'Unknown',
        inline: true,
      },
      { name: 'Order Specs', value: `${meta.size} • ${meta.style} • ${meta.format}`, inline: false }
    )
    .setTimestamp();

  await logToOrderLogs(interaction.guild, config, logEmbed);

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
    const payload = { content: '❌ Something went wrong while processing that action.', flags: MessageFlags.Ephemeral };
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp(payload).catch(() => {});
    } else {
      await interaction.reply(payload).catch(() => {});
    }
  }
});

// ---------------------------------------------------------------------------
// Express Showcase Website & API Server
// ---------------------------------------------------------------------------
const app = express();

app.use(express.static(PUBLIC_DIR));

app.get('/api/orders', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const ordersData = loadOrders();
  res.json({
    shopName: SHOP_NAME,
    inviteUrl: DISCORD_INVITE_URL || '#',
    botOnline: isBotOnline && client.isReady(),
    totalOrders: ordersData.totalOrders,
    orders: ordersData.orders,
  });
});

app.get('/api/health', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    ok: true,
    botOnline: isBotOnline && client.isReady(),
    uptimeSeconds: Math.floor(process.uptime()),
  });
});

app.listen(PORT, () => {
  console.log(`[Web] ${SHOP_NAME} showcase website running at http://localhost:${PORT}`);
});

// ---------------------------------------------------------------------------
// Process Guards & Login
// ---------------------------------------------------------------------------
process.on('unhandledRejection', (reason) => {
  console.error('[Process] Unhandled Rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[Process] Uncaught Exception:', err);
});

if (!DISCORD_TOKEN || DISCORD_TOKEN === 'your_discord_bot_token_here') {
  console.warn('====================================================================');
  console.warn('[Bot] DISCORD_TOKEN is not configured yet.');
  console.warn('[Bot] Copy .env.example to .env and fill in your Discord credentials.');
  console.warn('[Web] The showcase website is still running for local preview.');
  console.warn('====================================================================');
} else {
  client.login(DISCORD_TOKEN).catch((err) => {
    console.error('[Bot] Failed to login to Discord:', err.message);
  });
}
