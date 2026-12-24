# Artist Selvam — Discord Bot & Live Showcase Website

Complete Node.js Discord bot (`selvam's slave`) and linked real-time showcase website for the **Artist Selvam** Minecraft map art business.

---

## 1. Install Dependencies

Open a terminal inside this folder (`artist-selvam-bot`) and run:

```bash
npm install
```

---

## 2. Create Your Discord Bot & Copy IDs

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications) and click **New Application**.
2. Name it `selvam's slave`.
3. **(Recommended) Upload your custom Bot DP:**
   - Open **General Information** → upload your square logo under **App Icon** → click **Save Changes**.
   - Also open the **Bot** tab → upload the same image under **Icon** → click **Save Changes**.
   - *(Optional alternative)*: Save your image as `assets/bot-avatar.png`. On first login, the bot will apply it automatically once if `avatarApplied` is `false` in `config.json`.
4. Copy the **Application ID** from **General Information** → this is your `CLIENT_ID`.
5. Open the **Bot** tab:
   - Click **Reset Token** and copy the token → this is your `DISCORD_TOKEN`. *(Never share this publicly.)*
   - Under **Privileged Gateway Intents**, enable **SERVER MEMBERS INTENT** (required for the auto-role & welcome system).
   - Click **Save Changes**.
6. Invite the bot to your Discord server:
   - Go to **OAuth2 → URL Generator**.
   - Scopes: check `bot` and `applications.commands`.
   - Bot Permissions: check **Administrator** *(needed so `/setup` can rename the server, create roles, create categories/channels, and configure permissions)*.
   - Open the generated URL, pick your server, and authorize.
7. Enable **Developer Mode** in Discord (**User Settings → Advanced → Developer Mode**):
   - Right-click your server icon → **Copy Server ID** → `GUILD_ID`.
   - Right-click your own profile → **Copy User ID** → `OWNER_ID`.
8. Create a permanent invite link for your server (Set to *Never expire*, *No max uses*) → `DISCORD_INVITE_URL`.

---

## 3. Configure `.env`

Copy `.env.example` to `.env`:

```powershell
Copy-Item .env.example .env
```

Fill in your real values inside `.env`:

```env
DISCORD_TOKEN=your_discord_bot_token_here
CLIENT_ID=your_discord_application_client_id_here
GUILD_ID=your_discord_server_id_here
OWNER_ID=your_discord_user_id_here
DISCORD_INVITE_URL=https://discord.gg/your-invite-code
PORT=3000
SHOP_NAME=Artist Selvam
```

---

## 4. Run the Bot & Showcase Website

```bash
npm start
```

- The Discord bot logs in, sets its name to `selvam's slave` (if needed), applies `assets/bot-avatar.png` once (if present), and registers slash commands (`/setup`, `/addorder`, `/announce`).
- The live showcase website starts on **http://localhost:3000** (or your configured `PORT`).

---

## 5. Run One-Time Server Setup

Inside your Discord server, as the user matching `OWNER_ID`, run:

```
/setup
```

This **strictly one-time, owner-only** command automatically:
- Renames the server to `Artist Selvam`
- Creates roles: `Owner / Admin`, `Verified Member`, `VIP Client`
- Creates categories & channels:
  - **INFORMATION**: `#welcome`, `#rules`, `#pricing`, `#showcase`
  - **COMMUNITY**: `#general-chat`
  - **ORDERS**: `#order-here` (with the `Create Order Ticket` button)
  - **ACTIVE ORDERS** (private category for active ticket channels)
  - **STAFF LOGS**: `#order-logs` (private staff log channel)
- Posts formatted embeds into `#rules`, `#pricing`, and `#order-here`
- Locks itself permanently in `config.json` (`setupCompleted: true`)

---

## 6. Available Commands

| Command | Access | Description |
| --- | --- | --- |
| `/setup` | Owner only (one-time) | Builds the entire Discord server structure and posts embeds |
| `/addorder` | Owner / Admin | Manually adds a completed order to `#showcase`, `#order-logs`, and the website |
| `/announce` | Owner / Admin | Sends a clean formatted announcement embed to a selected channel |

---

## Troubleshooting

- **Missing Access / Failed to rename server**: Ensure the bot has **Administrator** permission and its role is positioned above any roles it assigns (`Verified Member`, `VIP Client`).
- **Welcome messages not firing**: Confirm **Server Members Intent** is enabled in the Discord Developer Portal under the **Bot** tab.
- **Website shows offline**: Make sure `DISCORD_TOKEN` is set correctly in `.env` and the console logs `Logged in as ...`.
