# Toggle 10% left/right padding on the active kitty window (zen mode).
# kitty.conf: map cmd+shift+z kitten zen_toggle.py


def zen_spacing(current_left, width_px, px_per_pt, pct=0.10):
    # None = kitty default padding = zen off
    if current_left is not None:
        return ['padding-h=default']
    return [f'padding-h={round(width_px * pct / px_per_pt, 1)}']


def main(args):
    pass


from kittens.tui.handler import result_handler


@result_handler(no_ui=True)
def handle_result(args, answer, target_window_id, boss):
    from kitty.fast_data_types import pt_to_px

    w = boss.window_id_map.get(target_window_id)
    if w is None:
        return
    g = w.geometry
    width_px = g.right - g.left + w.effective_padding('left') + w.effective_padding('right')
    px_per_pt = pt_to_px(1000.0, w.os_window_id) / 1000  # pt_to_px rounds to int
    boss.call_remote_control(w, ('set-spacing', f'--match=id:{w.id}', *zen_spacing(w.padding.left, width_px, px_per_pt)))
