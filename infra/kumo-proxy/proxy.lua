--[[
EMS KumoProxy policy (ADR-0008). Runs on every sending server (host networking, so the
connection leaves from the server's own IP and ufw applies). KumoMTA on the app server
authenticates with SOCKS5 username/password (RFC 1929); the firewall only lets the app server in.

Env: KUMO_PROXY_LISTEN (default 0.0.0.0:5000), KUMO_PROXY_USER, KUMO_PROXY_PASSWORD (required).
]]
local kumo = require 'kumo'

local function env(name, default)
  local value = os.getenv(name)
  if value == nil or value == '' then
    if default == nil then
      error('missing required environment variable ' .. name)
    end
    return default
  end
  return value
end

local LISTEN = env('KUMO_PROXY_LISTEN', '0.0.0.0:5000')
local USER = env 'KUMO_PROXY_USER'
local PASSWORD = env 'KUMO_PROXY_PASSWORD'
if #PASSWORD < 16 then
  error 'KUMO_PROXY_PASSWORD must be at least 16 characters'
end

kumo.on('proxy_init', function()
  kumo.start_proxy_listener {
    listen = LISTEN,
    require_auth = true,
  }
end)

kumo.on('proxy_server_auth_rfc1929', function(username, password, _conn_meta)
  return username == USER and password == PASSWORD
end)
