-- See https://wiki.hypr.land/Configuring/Basics/Monitors/
-- List current monitors and supported resolutions with: hyprctl monitors all
--
-- Optimized for retina-class 2x displays, like 13" 2.8K, 27" 5K, 32" 6K.

hl.env("GDK_SCALE", "2")

-- LG Ultrafine 4K - left side (enumerates as HDMI-A-1 or DP-1 depending on port).
hl.monitor({ output = "HDMI-A-1", mode = "3840x2160@60", position = "0x0", scale = 2 })
hl.monitor({ output = "DP-1", mode = "3840x2160@60", position = "0x0", scale = 2 })

-- Laptop - right of LG, vertically centered.
hl.monitor({ output = "eDP-1", mode = "2880x1800@120", position = "1920x90", scale = 2, vrr = 1 })

-- Workspaces 1-10 on the LG, matched by description since its port changes.
-- Without the LG, Hyprland falls back to the laptop.
for i = 1, 10 do
  hl.workspace_rule({ workspace = tostring(i), monitor = "desc:LG Electronics LG ULTRAFINE 411NTAB0S720", default = i == 1 })
end

-- Fallback for any other monitor.
hl.monitor({ output = "", mode = "preferred", position = "auto", scale = "auto" })
