-- Personal keybindings. Ported from the pre-quattro bindings.conf.
--
-- Omarchy loads its default binds first, so any combo we reuse must be
-- unbound before we rebind it or BOTH fire. rebind() does exactly that.

local function rebind(keys, description, dispatcher)
  hl.unbind(keys)
  o.bind(keys, description, dispatcher)
end

-- Global workspace numbers instead of Omarchy's per-monitor blocks
-- (default/hypr/monitor-workspaces.lua). The blocks renumber workspaces on
-- hotplug, so Super+A..G hit other windows after the LG goes away. Hyprland
-- alone moves a removed monitor's workspaces to the remaining one and back on
-- replug, keeping their ids. Overriding o.workspaces also covers the bar,
-- which calls o.workspaces.focus. Tested by omarchy/hypr/tests (make hypr-test).
local ws = o.workspaces
ws.reconcile = function() end
ws.workspace_id = function(_, slot) return slot end
ws.focus = function(slot) return hl.dsp.focus({ workspace = tostring(slot) }) end
ws.move_window = function(slot, follow)
  return hl.dsp.window.move({ workspace = tostring(slot), follow = follow ~= false })
end
ws.move_to_monitor = function(direction)
  return function()
    -- Hyprland reports a move toward no monitor as an error on screen.
    local target = hl.get_monitor(direction)
    if target then hl.dispatch(hl.dsp.workspace.move({ monitor = target.name })) end
  end
end
-- Omarchy's binds captured the block-aware closures at load; bind them again.
for n = 1, 10 do
  local key = "code:" .. (n + 9)
  rebind("SUPER + " .. key, "Switch to workspace " .. n, ws.focus(n))
  rebind("SUPER + SHIFT + " .. key, "Move window to workspace " .. n, ws.move_window(n))
  rebind("SUPER + SHIFT + ALT + " .. key, "Move window silently to workspace " .. n, ws.move_window(n, false))
end
for key, dir in pairs({ LEFT = "l", RIGHT = "r", UP = "u", DOWN = "d" }) do
  rebind("SUPER + SHIFT + ALT + " .. key, "Move workspace to " .. key:lower() .. " monitor", ws.move_to_monitor(dir))
end

-- Alt+Tab toggles between the two most recent workspaces.
hl.config({
  binds = {
    workspace_back_and_forth = true,
  },
})
rebind("ALT + TAB", "Toggle recent workspace", hl.dsp.focus({ workspace = "previous" }))

-- Focus windows with vim keys.
rebind("SUPER + H", "Focus prev", hl.dsp.window.cycle_next({ next = false }))
rebind("SUPER + J", "Focus down", hl.dsp.focus({ direction = "d" }))
rebind("SUPER + K", "Focus up", hl.dsp.focus({ direction = "u" }))
rebind("SUPER + L", "Focus next", hl.dsp.window.cycle_next())

-- Move/stack windows in scrolling layout (h/l = columns, j/k = stack vertically).
rebind("SUPER + SHIFT + H", "Move window left", hl.dsp.window.swap({ direction = "l" }))
rebind("SUPER + SHIFT + J", "Move window down", hl.dsp.window.swap({ direction = "d" }))
rebind("SUPER + SHIFT + K", "Move window up", hl.dsp.window.swap({ direction = "u" }))
rebind("SUPER + SHIFT + L", "Move window right", hl.dsp.window.swap({ direction = "r" }))

-- Promote stacked window into its own column.
rebind("SUPER + P", "Promote window to new column", hl.dsp.layout("promote"))

-- Cycle column width (centers focused column in viewport).
rebind("SUPER + M", "Grow column width", hl.dsp.layout("colresize +conf"))
rebind("SUPER + SHIFT + M", "Shrink column width", hl.dsp.layout("colresize -conf"))

-- Quick workspace switching.
rebind("SUPER + A", "Workspace 1", o.workspaces.focus(1))
rebind("SUPER + S", "Workspace 2", o.workspaces.focus(2))
rebind("SUPER + D", "Workspace 3", o.workspaces.focus(3))
rebind("SUPER + F", "Workspace 4", o.workspaces.focus(4))
rebind("SUPER + G", "Workspace 6", o.workspaces.focus(6))

-- Auto-assign apps to a workspace.
local app_slots = { kitty = 1, slack = 2, zen = 4 }
hl.on("window.open", function(window)
  local slot = window and app_slots[(window.class or ""):lower()]
  local monitor = hl.get_active_monitor()
  if not slot or not monitor then return end
  local id = o.workspaces.workspace_id(monitor, slot)
  hl.dispatch(hl.dsp.window.move({ workspace = tostring(id), window = "address:" .. window.address }))
end)
-- Slack stacks like GNOME/KDE: its popups (huddle) float instead of reflowing tiles.
o.window("(?i)slack", { float = true })
o.window("org.telegram.desktop", { float = true, size = { 380, 519 } })
o.window("signal", { float = true, size = { 562, 654 } })
-- MEGA reuses its dialog window, so without a size it keeps the old tiled size.
o.window("megasync", { float = true, size = { 400, 600 }, move = { "(monitor_w-412)", 36 } })

-- Omarchy menu on CTRL+SHIFT+SPACE (drop the default SUPER+ALT+SPACE).
hl.unbind("SUPER + ALT + SPACE")
rebind("CTRL + SHIFT + SPACE", "Omarchy menu", "omarchy-menu")

-- Application bindings.
rebind("SUPER + RETURN", "Terminal", 'uwsm-app -- xdg-terminal-exec --dir="$(omarchy-cmd-terminal-cwd)"')
rebind("SUPER + ALT + RETURN", "Tmux", 'uwsm-app -- xdg-terminal-exec --dir="$(omarchy-cmd-terminal-cwd)" bash -c "tmux attach || tmux new -s Work"')
rebind("SUPER + SHIFT + RETURN", "Browser", "omarchy-launch-browser")
rebind("SUPER + SHIFT + F", "File manager", "uwsm-app -- nautilus --new-window")
rebind("SUPER + ALT + SHIFT + F", "File manager (cwd)", 'uwsm-app -- nautilus --new-window "$(omarchy-cmd-terminal-cwd)"')
rebind("SUPER + SHIFT + B", "Browser", "omarchy-launch-browser")
rebind("SUPER + SHIFT + ALT + B", "Browser (private)", "omarchy-launch-browser --private")
rebind("SUPER + SHIFT + N", "Editor", "omarchy-launch-editor")
rebind("SUPER + SHIFT + D", "Docker", "omarchy-launch-tui lazydocker")
rebind("SUPER + SHIFT + G", "Signal", 'omarchy-launch-or-focus ^signal$ "uwsm-app -- signal-desktop"')
rebind("SUPER + SHIFT + O", "Obsidian", 'omarchy-launch-or-focus ^obsidian$ "uwsm-app -- obsidian"')
rebind("SUPER + SHIFT + W", "Typora", "uwsm-app -- typora --enable-wayland-ime")
rebind("SUPER + SHIFT + SLASH", "Passwords", "uwsm-app -- 1password")

-- Web apps.
rebind("SUPER + SHIFT + A", "ChatGPT", 'omarchy-launch-webapp "https://chatgpt.com"')
rebind("SUPER + SHIFT + T", "Kill Telegram", "pkill -f Telegram")
rebind("SUPER + SHIFT + ALT + A", "Grok", 'omarchy-launch-webapp "https://grok.com"')
rebind("SUPER + SHIFT + C", "Screenshot", "omarchy-capture-screenshot")
rebind("SUPER + SHIFT + E", "Email", 'omarchy-launch-webapp "https://app.hey.com"')
rebind("SUPER + SHIFT + Y", "YouTube", 'omarchy-launch-webapp "https://youtube.com/"')
rebind("SUPER + SHIFT + ALT + G", "WhatsApp", 'omarchy-launch-or-focus-webapp WhatsApp "https://web.whatsapp.com/"')
rebind("SUPER + SHIFT + CTRL + G", "Google Messages", 'omarchy-launch-or-focus-webapp "Google Messages" "https://messages.google.com/web/conversations"')
rebind("SUPER + SHIFT + P", "Google Photos", 'omarchy-launch-or-focus-webapp "Google Photos" "https://photos.google.com/"')
rebind("SUPER + SHIFT + X", "X", 'omarchy-launch-webapp "https://x.com/"')
rebind("SUPER + SHIFT + ALT + X", "X Post", 'omarchy-launch-webapp "https://x.com/compose/post"')

-- Dictation keys from before Alt + Space and Right Alt became the defaults.
-- Remove these lines to give the keys back to applications.
if o.dictation_installed and o.dictation_installed() then
  o.bind("SUPER + CTRL + X", "Toggle dictation", "omarchy-dictation toggle")
  o.bind_hold("F9", "Start dictation (push-to-talk)", "omarchy-dictation start", "Stop dictation (push-to-talk)", "omarchy-dictation stop")
end

-- Hex voice dictation (hold). Hyprland ignores the key Hex requests via the
-- portal, so bind it here. Plain id survives Hex hotkey changes.
rebind("SUPER + E", "Hex dictation", hl.dsp.global("anomaly.hex:dictation"))
