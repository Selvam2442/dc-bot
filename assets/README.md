# Assets Folder

Place an optional `bot-avatar.png` file in this folder before starting the bot.

- On startup, if `assets/bot-avatar.png` exists and `avatarApplied` is `false` in `config.json`, the bot will automatically attempt to set it as its Discord profile picture once and mark `avatarApplied: true`.
- Recommended image format: square PNG (512×512 or 1024×1024 px).
- Tip: The easiest and rate-limit-free method is uploading your DP directly in the **Discord Developer Portal → General Information → App Icon**.
