'use strict';

const { loadOrdersState, loadBotStatus } = require('../lib/store');

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 's-maxage=30, stale-while-revalidate=60');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  try {
    const [ordersData, status] = await Promise.all([loadOrdersState(), loadBotStatus()]);

    res.status(200).json({
      shopName: (process.env.SHOP_NAME || 'Artist Selvam').trim(),
      inviteUrl: (process.env.DISCORD_INVITE_URL || '#').trim() || '#',
      botOnline: status.botOnline,
      totalOrders: ordersData.totalOrders,
      orders: ordersData.orders,
    });
  } catch (err) {
    console.error('[API /api/orders] Error:', err);
    res.status(500).json({ error: 'Failed to load orders' });
  }
};
