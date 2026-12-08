# CompareEnergy TRMNL Recipe (Polling Strategy)

This directory contains ready-to-paste **TRMNL Framework v2 Liquid templates** for a **TRMNL Private Plugin / Marketplace Recipe** backed by `GET /api/trmnl/data`.

Using a **TRMNL Recipe** instead of a third-party OAuth plugin means anyone self-hosting CompareEnergy on their own Cloudflare Worker can install or fork the Recipe and point it directly at their own instance URL using a read-only Bearer API token (`ce_...`).

---

## Setup in TRMNL Dashboard

1. Create an API token in CompareEnergy at **`/settings/integrations`** (copy the `ce_...` token).
2. In TRMNL, go to **Plugins → Private Plugin** (or **New Recipe**):
   - **Strategy**: `Polling`
   - **Polling URL**: `{{ server_url }}/api/trmnl/data?range=7d`
   - **Polling Headers**:
     ```text
     Authorization: Bearer {{ api_token }}
     Accept: application/json
     ```
3. Add **Custom Form Fields** in TRMNL's plugin settings YAML:
   ```yaml
   - keyname: server_url
     field_type: url
     name: CompareEnergy Server URL
     description: Base URL of your Cloudflare Worker (e.g. https://energy.example.com)
     placeholder: https://energy.example.com
   - keyname: api_token
     field_type: password
     name: CompareEnergy API Token
     description: Personal ce_... bearer token generated at /settings/integrations
   - keyname: view_mode
     field_type: select
     name: Display Mode
     default: four_way
     options:
       - Four-Way Energy Hub: four_way
       - Classic Powerwall: powerwall
       - Solar Compare (Enphase vs Tesla): solar_compare
       - Savings & Payback: savings
   ```
4. Paste the Liquid files from this folder into TRMNL's markup editor:
   - `shared.liquid` → **Shared** tab
   - `full.liquid` → **Full** tab
   - `half_horizontal.liquid` → **Half Horizontal** tab
   - `half_vertical.liquid` → **Half Vertical** tab
   - `quadrant.liquid` → **Quadrant** tab
