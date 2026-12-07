-- Change the default Omarchy look'n'feel.

hl.config({
  general = {
    -- Change to niri-like side-scrolling layout.
    layout = "scrolling",
  },

  cursor = {
    -- amdgpu HW cursor drifts from real pointer at scale 2 → clicks miss.
    no_hardware_cursors = 1,
  },

  animations = {
    -- Disable all animations.
    enabled = false,
  },

  scrolling = {
    -- Don't auto-expand single column to full screen.
    fullscreen_on_one_column = false,
    -- Default new column width.
    column_width = 0.667,
    -- Preset widths for SUPER+M / SUPER+SHIFT+M cycling.
    explicit_column_widths = "0.667, 1.0",
    -- Center focused column in viewport (0 = center, 1 = fit).
    focus_fit_method = 0,
  },
})

-- Opt another application in to Omarchy's standard transparency.
-- Find its class with: hyprctl clients
-- o.transparent_window("my-app")
-- o.transparent_window("my-app", "0.9 0.85") -- Custom active/inactive opacity.
