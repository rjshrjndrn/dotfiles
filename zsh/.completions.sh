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
