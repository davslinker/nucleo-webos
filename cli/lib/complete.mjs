/* SPDX-License-Identifier: AGPL-3.0-or-later */
// Tab completion. Each shell's script hands the words typed so far to `nucleo __complete` and shows what comes back:
// one candidate per line (a folder ends with "/" and gets no space after it), or the single line "__files__" to fall
// back to the shell's own file completion (a local path). All the knowledge lives in cli.mjs, not in four scripts.
export const FILES = '__files__';
export const EMPTY = '__empty__';          // PowerShell 5.1 drops empty arguments: "the word being typed is empty"

const BASH = `# nucleo tab completion for bash — eval "$(nucleo completion bash)"
_nucleo() {
  local cur="\${COMP_WORDS[COMP_CWORD]}" IFS=$'\\n' out
  out=$(nucleo __complete --shell bash --line "\${COMP_LINE:0:COMP_POINT}" 2>/dev/null) || return 0
  if [[ "$out" == "${FILES}" ]]; then
    compopt -o filenames 2>/dev/null
    COMPREPLY=( $(compgen -f -- "$cur") )
    return 0
  fi
  COMPREPLY=( $out )
  compopt -o filenames 2>/dev/null
  if [[ \${#COMPREPLY[@]} -eq 1 && "\${COMPREPLY[0]}" == */ ]]; then compopt -o nospace 2>/dev/null; fi
}
complete -F _nucleo nucleo
`;

const ZSH = `# nucleo tab completion for zsh — eval "$(nucleo completion zsh)"
_nucleo() {
  local -a out dirs rest
  out=(\${(f)"$(nucleo __complete --shell zsh -- "\${(@)words[2,CURRENT]}" 2>/dev/null)"})
  if [[ "\${out[1]}" == "${FILES}" ]]; then _files; return; fi
  dirs=(\${(M)out:#*/}); rest=(\${out:#*/})
  (( \${#dirs} )) && compadd -S '' -- \$dirs
  (( \${#rest} )) && compadd -- \$rest
  return 0
}
(( \$+functions[compdef] )) || { autoload -Uz compinit && compinit; }
compdef _nucleo nucleo
`;

const FISH = `# nucleo tab completion for fish — nucleo completion fish > ~/.config/fish/completions/nucleo.fish
function __nucleo_complete
  set -l cur (commandline -ct)
  set -l tokens (commandline -opc) "$cur"
  set -l out (nucleo __complete --shell fish -- $tokens[2..-1] 2>/dev/null)
  if test "$out" = "${FILES}"
    __fish_complete_path (commandline -ct)
  else
    printf '%s\\n' $out
  end
end
complete -c nucleo -f -a '(__nucleo_complete)'
`;

const POWERSHELL = `# nucleo tab completion for PowerShell — nucleo completion powershell | Out-String | Invoke-Expression
Register-ArgumentCompleter -Native -CommandName nucleo, nucleo.cmd, nucleo.ps1 -ScriptBlock {
  param($wordToComplete, $commandAst, $cursorPosition)
  $words = @($commandAst.CommandElements | Select-Object -Skip 1 | Where-Object { $_.Extent.StartOffset -lt $cursorPosition } | ForEach-Object { $_.Extent.Text })
  if ($wordToComplete -eq '') { $words += '${EMPTY}' }
  $out = @(& nucleo __complete --shell powershell -- @words 2>$null)
  if ($out.Count -eq 0 -or $out[0] -eq '${FILES}') { return }
  foreach ($c in $out) {
    # PowerShell reads ' and the typographic quotes \\u2018-\\u201B alike: every one is doubled inside the quotes
    $text = if ($c -match '[\\s''\\u2018-\\u201B\`"$;,(){}@&|<>#\\[\\]]') { "'" + ($c -replace '[''\\u2018-\\u201B]', '$0$0') + "'" } else { $c }
    [System.Management.Automation.CompletionResult]::new($text, $c, 'ParameterValue', $c)
  }
}
`;

export function script(shell) {
  return { bash: BASH, zsh: ZSH, fish: FISH, powershell: POWERSHELL, pwsh: POWERSHELL }[String(shell).toLowerCase()] || null;
}

// Split a command line the way a shell would, enough for completion: quotes and backslash escapes (not on Windows
// paths: a backslash before a letter stays). A line ending in a space means the word being typed is empty.
export function splitLine(line) {
  const words = [];
  let cur = '', quote = null, started = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) { if (ch === quote) quote = null; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; started = true; continue; }
    if (ch === '\\' && i + 1 < line.length && /[\s"'\\]/.test(line[i + 1])) { cur += line[++i]; started = true; continue; }
    if (/\s/.test(ch)) { if (started) { words.push(cur); cur = ''; started = false; } continue; }
    cur += ch; started = true;
  }
  words.push(started ? cur : '');
  return words;
}
