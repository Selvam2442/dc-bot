'use strict';

const { loadBotStatus } = require('../lib/store');

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 's-maxage=30, stale-while-revalidate=60');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  try {
    const status = await loadBotStatus();
    res.status(200).json({
      ok: true,
      botOnline: status.botOnline,
      lastHeartbeat: status.updatedAt,
      botTag: status.tag,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
};
