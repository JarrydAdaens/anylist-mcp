$ErrorActionPreference='Stop'
$file=Join-Path $PSScriptRoot 'account.xml'
if(Test-Path -LiteralPath $file) {
  $account=Import-Clixml -LiteralPath $file
  $env:ANYLIST_USERNAME=$account.Email
  $env:ANYLIST_PASSWORD=([PSCredential]::new($account.Email,$account.Password)).GetNetworkCredential().Password
  $env:ANYLIST_LIST_NAME=$account.List
}
$docker=Join-Path $env:ProgramFiles 'Docker\Docker\resources\bin\docker.exe'
$proc=Start-Process -FilePath $docker -ArgumentList 'run --rm -i --no-healthcheck --cap-drop=ALL --security-opt=no-new-privileges -e ANYLIST_USERNAME -e ANYLIST_PASSWORD -e ANYLIST_LIST_NAME anylist-mcp:862183d node -e "process.stdin.once(''end'',()=>process.exit(0));import(''./src/server.js'')"' -NoNewWindow -Wait -PassThru
exit $proc.ExitCode
