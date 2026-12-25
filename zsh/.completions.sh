source <(kubectl completion zsh)
source <(stern --completion=zsh)
source <(helm completion zsh)
eval "$(gopass completion zsh)"
# source <(k3d completion zsh)
# source <(eksctl completion zsh)
# source <(argocd completion zsh)

# Tab completion for gwc function
# Lists worktree branch names for switching between worktrees
# For detached HEAD (e.g., tags), shows the folder basename instead of the raw git label
_gwc() {
    local worktrees
    worktrees=($(git worktree list | awk '{
        branch = $3
        gsub(/[\[\]]/, "", branch)
        # detached HEAD shows as "(detached" - use folder name instead
        if (branch ~ /^\(/) {
            n = split($1, parts, "/")
            print parts[n]
        } else {
            print branch
        }
    }'))
    _describe 'worktrees' worktrees
}
compdef _gwc gwc

# Tab completion for gwa function
# Lists branches available for creating new worktrees
# Excludes branches that already have a worktree
# gwa <name>: local branches, origin branches (gwa tracks origin/<name>) and
# tags, minus branches already checked out in a worktree.
_gwa_refs() {
    local -A skip
    local ref
    for ref in ${(f)"$(git worktree list --porcelain 2>/dev/null | sed -n 's|^branch refs/heads/||p')"}; do skip[$ref]=1; done
    for ref in ${(f)"$(git for-each-ref --format='%(refname:lstrip=2)' refs/heads 2>/dev/null)"}; do
        (( $+skip[$ref] )) || print -r -- "${ref}:local"; skip[$ref]=1
    done
    for ref in ${(f)"$(git for-each-ref --format='%(refname:lstrip=3)' refs/remotes/origin 2>/dev/null)"}; do
        [[ $ref == HEAD ]] || (( $+skip[$ref] )) || print -r -- "${ref}:origin"
    done
    for ref in ${(f)"$(git for-each-ref --format='%(refname:lstrip=2)' refs/tags 2>/dev/null)"}; do print -r -- "${ref}:tag"; done
}
_gwa_names() { local -a refs=(${(f)"$(_gwa_refs)"}); _describe 'branch or tag' refs }
_gwa_remote_refs() {
    local -a refs=(${(f)"$(git for-each-ref --format='%(refname:lstrip=2)' refs/remotes 2>/dev/null | grep -v '/HEAD$')"})
    compadd -a refs
}
_gwa() {
    _arguments \
        '(-r --remote)'{-r,--remote}'[branch from remote ref]:remote ref:_gwa_remote_refs' \
        '(-p --path)'{-p,--path}'[base path for worktree]:path:_directories' \
        '1:branch or tag:_gwa_names' \
        '2:folder name: '
}

# Tab completion for gwr function
# Lists worktree branch names for removing worktrees
# For detached HEAD (e.g., tags), shows the folder basename instead of the raw git label
_gwr() {
    local worktrees
    worktrees=($(git worktree list | awk '{
        branch = $3
        gsub(/[\[\]]/, "", branch)
        # detached HEAD shows as "(detached" - use folder name instead
        if (branch ~ /^\(/) {
            n = split($1, parts, "/")
            print parts[n]
        } else {
            print branch
        }
    }'))
    _describe 'worktrees' worktrees
}

compdef _gwa gwa
compdef _gwr gwr

# Tab completion for kk and sk: names in gopass (no PIN needed)
_gopass_names() { reply=(${${(f)"$(gopass ls --flat $1 2>/dev/null)"}#$1/}) }
_kk() { local -a reply expl; _gopass_names kube; _wanted names expl kubeconfig compadd -a reply }
_sk() { local -a reply expl; _gopass_names ssh; reply+=(${(u)reply:h}); _wanted names expl 'ssh key' compadd -a reply }
compdef _kk kk
compdef _sk sk

# TAB = normal completion. TAB TAB = inline picker over zsh's own matches:
# TAB/Shift-TAB cycle, typing fuzzy-filters, Enter/Space insert, Esc cancels.
# Bound here because `fzf --zsh` in .zshrc rebinds ^I before this file loads.
# Async autosuggest rewrites LASTWIDGET after a TAB edits the line, so also
# accept it when the line is exactly as the first TAB left it.
tab-tab() {
    if (( _tt_armed )) && [[ $LASTWIDGET == tab-tab ||
          ( $LASTWIDGET == autosuggest-* && $_tt_state == $HISTNO:$CURSOR:$BUFFER ) ]]; then
        _tt_armed=0
        _tt_pick
    else
        setopt localoptions noautolist  # a list would eat the 2nd TAB
        zle expand-or-complete
        typeset -g _tt_state=$HISTNO:$CURSOR:$BUFFER _tt_armed=1
    fi
}

# Sets from compadd args: _tt_dname (-d array name), _tt_label (-X group label),
# _tt_query (-O/-A/-D given) and _tt_opts (the options, minus the ones that
# supply words or displays, so the call can be replayed with a single word).
_tt_parse() {
    _tt_dname= _tt_label= _tt_query=0 _tt_opts=()
    local _tt_a _tt_c _tt_v; local -i _tt_i=1 _tt_j
    while (( _tt_i <= $# )); do
        _tt_a=${@[_tt_i]}
        [[ $_tt_a == (-|--) || $_tt_a != -?* ]] && return
        for (( _tt_j = 2; _tt_j <= $#_tt_a; _tt_j++ )); do
            _tt_c=$_tt_a[_tt_j] _tt_v=${_tt_a[_tt_j+1,-1]}
            if [[ $_tt_c == [PSpsiIWJVXxrRMFOADEd] ]]; then
                [[ -z $_tt_v ]] && _tt_v=${@[++_tt_i]}
                case $_tt_c in d) _tt_dname=$_tt_v ;; X) _tt_label=$_tt_v ;; [OAD]) _tt_query=1 ;; esac
                [[ $_tt_c == [dE] ]] || _tt_opts+=(-$_tt_c "$_tt_v")
                break
            elif [[ $_tt_c == o ]]; then  # optional arg: attached, or next if not an option
                [[ -z $_tt_v && ${@[_tt_i+1]} != -* ]] && _tt_v=${@[++_tt_i]}
                _tt_opts+=(-o$_tt_v)
                break
            fi
            [[ $_tt_c == [akl] ]] || _tt_opts+=(-$_tt_c)  # a/k: words are array names
        done
        (( _tt_i++ ))
    done
}

# Shadows the compadd builtin while _main_complete runs. Locals are _tt_
# prefixed because args name the caller's arrays (-a, -d, -F).
_tt_compadd() {
    local -a _tt_h _tt_d _tt_opts
    _tt_parse "$@"
    (( _tt_query )) && { builtin compadd "$@"; return }
    if [[ $_tt_mode == collect ]]; then
        # shortcut: literal "(...)" -d lists show the bare word, fine until a completer uses them
        [[ -n $_tt_dname && $_tt_dname != \(* ]] && _tt_d=("${(@P)_tt_dname}")
        builtin compadd -O _tt_h ${_tt_d:+-D} ${_tt_d:+_tt_d} "$@"  # two words, not "-D _tt_d"
        (( ++_tt_ncall ))
        local -i _tt_k; local _tt_e
        for (( _tt_k = 1; _tt_k <= $#_tt_h; _tt_k++ )); do
            _tt_e="$_tt_ncall"$'\t'"$_tt_h[_tt_k]"$'\t'"${_tt_d[_tt_k]:-$_tt_h[_tt_k]}"$'\t'"$_tt_label"
            (( $+_tt_seen[$_tt_e] )) && continue  # zsh merges identical matches too (git paths)
            _tt_seen[$_tt_e]=1 _tt_hits+=("$_tt_e")
        done
        builtin compadd "$@"  # really add, so _main_complete stops at the right matcher
    else
        (( ++_tt_ncall == _tt_pick_call )) || return 1
        # same options, only the picked word: zsh still applies quoting and suffixes
        builtin compadd "${_tt_opts[@]}" -- "$_tt_pick_word"
    fi
}

_tt_complete() {  # completion widget body; _tt_mode = collect | insert
    _tt_ncall=0
    # format makes completers pass their group label as compadd -X ("local head").
    # Set in both modes so collect and insert see the same compadd calls.
    local -a _tt_fmt
    zstyle -g _tt_fmt ':completion:*:descriptions' format
    {
        zstyle ':completion:*:descriptions' format '%d'
        functions[compadd]=$functions[_tt_compadd]
        _main_complete
    } always {
        unfunction compadd
        if (( $#_tt_fmt )); then zstyle ':completion:*:descriptions' format "$_tt_fmt[@]"
        else zstyle -d ':completion:*:descriptions' format; fi
    }
    if [[ $_tt_mode == collect ]]; then
        compstate[insert]= compstate[list]=
    else
        compstate[insert]=1 compstate[list]=
    fi
}

# Inline picker: zle draws the list under the real prompt (POSTDISPLAY), the
# prompt holds the focused item, fzf --filter ranks the list as you type.
_tt_pick() {
    setopt localoptions extendedglob
    typeset -ga _tt_hits=()
    typeset -gA _tt_seen=()
    typeset -g _tt_mode=collect
    zle _tt_widget
    (( $#_tt_hits )) || return
    local lb=$LBUFFER rb=$RBUFFER query= key k2 k3 word dir= feed= post row hit
    local -a rh=("${region_highlight[@]}") idx
    local -i sel=1 top=1 n i max=8 accept=0 hs pad
    local lab
    word=${lb##*[[:space:]]}
    [[ $word == */* ]] && dir=${word%/*}/
    for (( i = 1; i <= $#_tt_hits; i++ )); do feed+="$i"$'\t'"${_tt_hits[i]#*$'\t'*$'\t'}"$'\n'; done
    {
        while :; do
            if [[ -z $query ]]; then idx=({1..$#_tt_hits})
            else idx=(${${(f)"$(fzf --filter=$query --delimiter=$'\t' --nth=2.. <<<$feed)"}%%$'\t'*})
            fi
            n=$#idx
            (( n )) && (( sel = (sel - 1 + n) % n + 1 ))  # wrap around
            (( sel < top )) && top=sel
            (( sel >= top + max )) && (( top = sel - max + 1 ))
            if (( n )); then
                hit=${${_tt_hits[idx[sel]]#*$'\t'}%%$'\t'*}
                # shortcut: preview guesses the inserted text (dir + quoted word); Enter lets zsh insert it exactly
                LBUFFER=${lb%$word}$dir${(q)hit}
            else
                LBUFFER=$lb
            fi
            RBUFFER=$rb
            post=$'\n'"> $query  ($n/$#_tt_hits)"
            region_highlight=("${rh[@]}")
            for (( i = top; i <= n && i < top + max; i++ )); do
                hit=$_tt_hits[idx[i]]  # call TAB word TAB display TAB label
                lab=${hit##*$'\t'}
                row="  ${${hit#*$'\t'*$'\t'}%$'\t'*}"
                (( pad = COLUMNS - 2 - $#row - $#lab ))
                if (( pad < 2 )); then row=${row[1,COLUMNS-4-$#lab]} pad=2; fi
                [[ -n $lab ]] && row+=${(l:pad:)}$lab
                (( hs = $#BUFFER + $#post + 1 ))
                (( i == sel )) && region_highlight+=("$hs $(( hs + $#row )) standout")
                (( i != sel && $#lab )) && region_highlight+=("$(( hs + $#row - $#lab )) $(( hs + $#row )) fg=8")
                post+=$'\n'$row
            done
            POSTDISPLAY=$post
            zle -R
            read -k 1 key || break
            if [[ $key == $'\e' ]]; then  # escape sequence, or a lone Esc
                read -t 0.03 -k 1 k2 && { key+=$k2; [[ $k2 == [\[O] ]] && read -t 0.03 -k 1 k3 && key+=$k3 }
            fi
            case $key in
                $'\t'|$'\e[B'|$'\eOB') (( sel++ )) ;;
                $'\e[Z'|$'\e[A'|$'\eOA') (( sel-- )) ;;
                $'\r'|$'\n') accept=1; break ;;
                ' ') accept=2; break ;;
                $'\e'|$'\a'|$'\x03') break ;;  # Esc, ^G, ^C
                $'\x7f'|$'\b')
                    [[ -n $query ]] || { accept=3; break }  # empty query: edit the arg
                    query=${query[1,-2]} sel=1 ;;
                [[:print:]]) query+=$key sel=1 ;;
            esac
        done
    } always {
        POSTDISPLAY= LBUFFER=$lb RBUFFER=$rb
        region_highlight=("${rh[@]}")
    }
    (( accept && n )) || { zle -R; return }
    hit=$_tt_hits[idx[sel]]
    typeset -g _tt_pick_call=${hit%%$'\t'*} _tt_pick_word=${${hit#*$'\t'}%%$'\t'*}
    _tt_mode=insert
    zle _tt_widget
    (( accept == 2 )) && zle -U ' '  # zsh types the space, replacing its own suffix
    (( accept == 3 )) && zle backward-delete-char
}

zle -C _tt_widget complete-word _tt_complete
zle -N tab-tab
bindkey -M viins '^I' tab-tab
bindkey -M emacs '^I' tab-tab
