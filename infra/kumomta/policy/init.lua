--[[
EMS KumoMTA policy (ADR-0001, ADR-0008). One policy for local and production; differences come from env:
  KUMO_SMARTHOST set   → local: every message goes to that host:port (the mock receiver), no TLS
  KUMO_SMARTHOST empty → production: normal MX delivery with the shipped traffic-shaping rules
  KUMO_GENERATED_DIR   → pairs, DKIM keys and bounce domains come from `pnpm mta:config`
                         (pairs.json, dkim_data.toml, listener_domains.toml); unset → the static
                         local files next to this policy
  Strict mode (production, or KUMO_STRICT=true) fails closed: generated config required, every pair
  egresses through its KumoProxy with SOCKS5 auth (KUMO_PROXY_USER / KUMO_PROXY_PASSWORD), and a
  message is refused unless its tenant is a known pair and its From domain has a DKIM key.

Contract with the EMS app:
  - Injection: POST /api/inject/v1 with HTTP Basic auth (MTA_INJECT_USER / MTA_INJECT_PASSWORD).
  - X-Tenant: pair-<n>  → tenant + egress pool (one IP/EHLO per pool). Required, then removed.
  - X-Campaign: <uuid>  → Kumo campaign. Removed before delivery.
  - Log records → POST MTA_WEBHOOK_URL as a JSON array, signed:
      X-EMS-Timestamp: <unix seconds>
      X-EMS-Signature: v1=<hex HMAC-SHA256(MTA_WEBHOOK_SECRET, timestamp .. "." .. body)>
]]
local kumo = require 'kumo'
local sources = require 'policy-extras.sources'
local dkim_sign = require 'policy-extras.dkim_sign'
local listener_domains = require 'policy-extras.listener_domains'
local log_hooks = require 'policy-extras.log_hooks'
local shaping = require 'policy-extras.shaping'

local POLICY_DIR = '/opt/kumomta/etc/policy'

local function env(name, required)
  local value = os.getenv(name)
  if required and (value == nil or value == '') then
    error('missing required environment variable ' .. name)
  end
  if value == '' then
    return nil
  end
  return value
end

local INJECT_USER = env('MTA_INJECT_USER', true)
local INJECT_PASSWORD = env('MTA_INJECT_PASSWORD', true)
local WEBHOOK_URL = env('MTA_WEBHOOK_URL', true)
local WEBHOOK_SECRET = env('MTA_WEBHOOK_SECRET', true)
local SMARTHOST = env('KUMO_SMARTHOST', false)
local HOSTNAME = env('KUMO_HOSTNAME', false) or 'kumomta.local'
local GENERATED_DIR = env('KUMO_GENERATED_DIR', false)
local STRICT = not SMARTHOST or env('KUMO_STRICT', false) == 'true'

-- Pairs (ADR-0008): generated from the EMS pair registry, or the static local stand-ins.
local PAIRS = {} -- tenant → pair entry from pairs.json
local DKIM_DOMAINS = {} -- sending domains with a signing key
local sources_data = POLICY_DIR .. '/sources.toml'
local dkim_data = POLICY_DIR .. '/dkim_data.toml'
local listener_data = POLICY_DIR .. '/listener_domains.toml'

if GENERATED_DIR then
  local generated = kumo.json_load(GENERATED_DIR .. '/pairs.json')
  local proxy_user = env('KUMO_PROXY_USER', STRICT)
  local proxy_password = env('KUMO_PROXY_PASSWORD', STRICT)
  local data = { source = {}, pool = { quarantine = {} } }
  for _, pair in ipairs(generated.pairs or {}) do
    if STRICT and (not pair.proxy_server or pair.proxy_server == '') then
      error('pair ' .. pair.tenant .. ' has no KumoProxy: refusing to send from the app server itself')
    end
    local source = {
      ehlo_domain = pair.ehlo_domain,
      socks5_proxy_server = pair.proxy_server,
      socks5_proxy_source_address = pair.source_address,
    }
    if proxy_user then
      source.socks5_proxy_username = proxy_user
      -- A KeySource: a bare string would be read as a file path.
      source.socks5_proxy_password = { key_data = proxy_password }
    end
    data.source[pair.tenant] = source
    data.pool[pair.tenant] = { [pair.tenant] = {} }
    PAIRS[pair.tenant] = pair
    if pair.dkim then
      DKIM_DOMAINS[pair.domain] = true
    end
  end
  sources_data = data
  dkim_data = GENERATED_DIR .. '/dkim_data.toml'
  listener_data = GENERATED_DIR .. '/listener_domains.toml'
elseif STRICT then
  error 'KUMO_GENERATED_DIR is required in production (run pnpm mta:config --apply)'
end

-- Record types the EMS turns into events (ADR-0003). Reception/Delayed etc. are not sent.
local FORWARDED_TYPES = {
  Delivery = true,
  Bounce = true,
  TransientFailure = true,
  Expiration = true,
  AdminBounce = true,
  OOB = true,
  Feedback = true,
}

-- Egress sources + one pool per pair (sources.toml); DKIM keys per sending domain.
sources:setup { sources_data }
local dkim_signer = dkim_sign:setup { dkim_data }
local shaper = nil
if not SMARTHOST then
  shaper = shaping:setup { '/opt/kumomta/share/policy-extras/shaping.toml' }
end

log_hooks:new {
  name = 'ems',
  batch_size = 100,
  log_parameters = {
    headers = { 'X-EMS-ID' },
    meta = { 'tenant', 'campaign', 'extra' },
  },
  filter = function(msg)
    local record = msg:get_meta 'log_record'
    return not FORWARDED_TYPES[record.type] -- true = skip
  end,
  constructor = function(_domain, _tenant, _campaign)
    local client = kumo.http.build_client {}
    local connection = {}

    function connection:send_batch(messages)
      local records = {}
      for _, msg in ipairs(messages) do
        table.insert(records, msg:get_data())
      end
      local body = '[' .. table.concat(records, ',') .. ']'
      local timestamp = tostring(os.time())
      local signature = kumo.digest.hmac_sha256(
        { key_data = WEBHOOK_SECRET },
        timestamp .. '.' .. body
      ).hex
      local response = client
        :post(WEBHOOK_URL)
        :header('Content-Type', 'application/json')
        :header('X-EMS-Timestamp', timestamp)
        :header('X-EMS-Signature', 'v1=' .. signature)
        :body(body)
        :send()
      local disposition = string.format(
        'webhook %d %s: %s',
        response:status_code(),
        response:status_reason(),
        response:text()
      )
      if response:status_is_success() then
        -- The returned string is the delivery disposition; returning nothing is an error.
        return disposition
      end
      if response:status_code() == 400 then
        -- The app rejected the batch envelope itself: retrying the same bytes cannot succeed.
        kumo.reject(500, disposition)
      end
      -- Anything else (401 during a secret rotation, 5xx, app restarting): retry with backoff.
      kumo.reject(400, disposition)
    end

    function connection:close()
      client:close()
    end

    return connection
  end,
}

kumo.on('init', function()
  kumo.define_spool { name = 'data', path = '/var/spool/kumomta/data', kind = 'RocksDB' }
  kumo.define_spool { name = 'meta', path = '/var/spool/kumomta/meta', kind = 'RocksDB' }

  kumo.configure_local_logs {
    log_dir = '/var/log/kumomta',
    max_segment_duration = '10s',
    headers = { 'X-EMS-ID' },
  }

  kumo.configure_bounce_classifier {
    files = { '/opt/kumomta/share/bounce_classifier/iana.toml' },
  }

  -- Injection API. Only localhost (kcli inside the container) skips auth; the app uses Basic auth.
  kumo.start_http_listener {
    listen = '0.0.0.0:8000',
    trusted_hosts = { '127.0.0.1', '::1' },
  }

  -- Inbound SMTP: only for out-of-band bounces and ARF reports to bounce.<domain> (ADR-0003).
  kumo.start_esmtp_listener {
    listen = '0.0.0.0:25',
    hostname = HOSTNAME,
    relay_hosts = { '127.0.0.1' },
  }
end)

-- The app authenticates with Basic auth and is placed in the "ems-app" group, which acl.toml
-- grants the suspend API (pause/cancel/kill switch). Injection uses the product default ACL.
kumo.on('http_server_validate_auth_basic', function(user, password)
  if user == INJECT_USER and password ~= nil and password == INJECT_PASSWORD then
    return {
      identities = { { identity = user, context = 'HttpBasicAuth' } },
      groups = { 'ems-app' },
    }
  end
  return false
end)

local get_acl_map = kumo.memoize(function()
  return kumo.aaa.load_acl_map(POLICY_DIR .. '/acl.toml')
end, { name = 'ems_acl_map', ttl = '5 minutes', capacity = 2 })

kumo.on('get_acl_definition', function(resource)
  return get_acl_map():get(resource)
end)

kumo.on(
  'get_listener_domain',
  listener_domains:setup { listener_data }
)

kumo.on('http_message_generated', function(msg)
  local tenant = msg:get_first_named_header_value 'X-Tenant'
  if not tenant or not tenant:match '^pair%-%d+$' then
    -- Never let a message without a pair fall through to a default egress path.
    error 'X-Tenant header with value pair-<n> is required'
  end
  if STRICT then
    if not PAIRS[tenant] then
      error('unknown pair ' .. tenant .. ' (not in the generated KumoMTA config)')
    end
    local from = msg:from_header()
    if not from or not DKIM_DOMAINS[string.lower(from.domain)] then
      error('no DKIM key for the From domain: refusing to send unsigned mail')
    end
  end
  msg:set_meta('tenant', tenant)
  local campaign = msg:get_first_named_header_value 'X-Campaign'
  if campaign then
    msg:set_meta('campaign', campaign)
  end
  msg:remove_all_named_headers 'X-Tenant'
  msg:remove_all_named_headers 'X-Campaign'
  -- Signing must come last, after every header change.
  dkim_signer(msg)
end)

kumo.on('get_queue_config', function(domain, tenant, _campaign, _routing_domain)
  if domain:match '%.log_hook$' then
    return nil -- the log hook helper configures its own queue
  end
  local config = {
    -- No tenant means the message did not come through the EMS injection path: park it.
    egress_pool = tenant or 'quarantine',
    retry_interval = SMARTHOST and '30s' or '10m',
    max_retry_interval = SMARTHOST and '2m' or '2h',
    max_age = SMARTHOST and '10m' or '3d',
  }
  if SMARTHOST then
    config.protocol = { smtp = { mx_list = { SMARTHOST } } }
  end
  return kumo.make_queue_config(config)
end)

kumo.on('get_egress_path_config', function(routing_domain, egress_source, site_name)
  if SMARTHOST then
    return kumo.make_egress_path {
      enable_tls = 'Disabled',
      connection_limit = 20,
      max_deliveries_per_connection = 500,
    }
  end
  return shaper(routing_domain, egress_source, site_name)
end)
