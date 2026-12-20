$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
$form=New-Object Windows.Forms.Form
$form.Text='AnyList MCP - local Docker setup'
$form.ClientSize=New-Object Drawing.Size(455,300)
$form.StartPosition='CenterScreen'
$form.TopMost=$true
$form.FormBorderStyle='FixedDialog'
$form.MaximizeBox=$false
function Add-Field($label,$top) {
  $caption=New-Object Windows.Forms.Label
  $caption.Text=$label
  $caption.SetBounds(18,$top,415,20)
  $form.Controls.Add($caption)
  $box=New-Object Windows.Forms.TextBox
  $box.SetBounds(18,($top+21),415,24)
  $form.Controls.Add($box)
  return $box
}
$email=Add-Field 'AnyList email' 10
$password=Add-Field 'AnyList password' 66
$password.UseSystemPasswordChar=$true
$list=Add-Field 'Default shopping list (optional, exact name)' 122
$info=New-Object Windows.Forms.Label
$info.Text='This unofficial server uses your AnyList login. Windows encrypts the saved password for your account. Docker administrators can inspect the running container environment.'
$info.SetBounds(18,180,415,62)
$form.Controls.Add($info)
$save=New-Object Windows.Forms.Button
$save.Text='Save locally'
$save.SetBounds(305,250,126,32)
$form.Controls.Add($save)
$form.AcceptButton=$save
$save.Add_Click({
  if (!$email.Text.Trim() -or !$password.Text) {
    $info.Text='Enter both your email and your password.'
    return
  }
  $secret=$null
  $pending=$null
  try {
    $save.Enabled=$false
    $secret=[System.Security.SecureString]::new()
    foreach ($ch in $password.Text.ToCharArray()) { $secret.AppendChar($ch) }
    $secret.MakeReadOnly()
    $target=[IO.Path]::Combine($PSScriptRoot,'account.xml')
    $pending=$target+'.'+[guid]::NewGuid().ToString('N')+'.tmp'
    [pscustomobject]@{Email=$email.Text.Trim();Password=$secret;List=$list.Text.Trim()} | Export-Clixml -LiteralPath $pending -ErrorAction Stop
    $check=Import-Clixml -LiteralPath $pending -ErrorAction Stop
    if ($check.Password -isnot [securestring] -or $check.Password.Length -ne $secret.Length) {throw 'Verification failed'}
    if ([IO.File]::Exists($target)) { [IO.File]::Replace($pending,$target,[System.Management.Automation.Language.NullString]::Value) }
    else { [IO.File]::Move($pending,$target) }
    $password.Clear()
    $form.Close()
  } catch {
    $info.Text='Could not save the encrypted login. Your previous settings are unchanged. Please retry. Error type: '+$_.Exception.GetType().Name
    $save.Enabled=$true
  } finally {
    if ($secret) { $secret.Dispose() }
    if ($pending -and [IO.File]::Exists($pending)) { try { [IO.File]::Delete($pending) } catch {} }
  }
})
[void]$form.ShowDialog()
$form.Dispose()
