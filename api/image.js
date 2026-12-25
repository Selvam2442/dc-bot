'use strict';

const { get } = require('@vercel/blob');

module.exports = async function handler(req, res) {
  try {
    const key = typeof req.query.key === 'string' ? req.query.key.trim() : '';

    // Only allow serving uploaded showcase and ticket reference images
    const allowedPrefix = key.startsWith('showcase-images/') || key.startsWith('ticket-refs/');
    if (!key || !allowedPrefix || key.includes('..') || key.includes('\\')) {
      res.status(400).json({ error: 'Invalid image key' });
      return;
    }

    const result = await get(key, { access: 'private' });
    if (!result || result.statusCode !== 200 || !result.stream) {
      res.status(404).json({ error: 'Image not found' });
      return;
    }

    const contentType =
      (result.blob && result.blob.contentType) ||
      (result.headers && typeof result.headers.get === 'function' && result.headers.get('content-type')) ||
      'image/png';

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');

    const buffer = Buffer.from(await new Response(result.stream).arrayBuffer());
    res.status(200).send(buffer);
  } catch (err) {
    console.error('[API /api/image] Error:', err);
    res.status(500).json({ error: 'Failed to load image' });
  }
};
