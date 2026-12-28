run ./install.sh

or

curl -LO bit.ly/webinit && bash webinit-sh

### To auomatically stop/start bluetooth service while sleep

sudo stow etc -t /etc
sudo systemctl enable --now bluetooth.suspend.service

### To install fonts

ref: https://github.com/getnf/getnf

## To install flatpak systemd packages

# have to create the folders physically, not linking

# If there is no such directory, tree, stow will not create it, unless you use --no-folding

stow flatpak -t ~/ --no-folding

## To link the home packages on macOS

mise links them (`mise/.config/mise/config.macos.toml`). Linux uses Stow.

mise dot status
mise dot apply

To go back to Stow, delete `config.macos.toml` and `~/.local/state/mise/dotfiles`.
