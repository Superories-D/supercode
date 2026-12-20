param([Parameter(Mandatory=$true)][string]$TargetFile, [switch]$CreateNew)
$ErrorActionPreference = 'Stop'
$full = [IO.Path]::GetFullPath($TargetFile)
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if ($CreateNew) {
  # Elevated Windows processes can default the owner of a new file to Administrators.
  # Apply user ownership only at exclusive creation. Never change an existing input.
  $user = [Security.Principal.WindowsIdentity]::GetCurrent().User
  $system = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
  $security = [Security.AccessControl.FileSecurity]::new()
  $security.SetOwner($user)
  $security.SetAccessRuleProtection($true, $false)
  foreach ($identity in @($user, $system)) {
    $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($identity, 'FullControl', 'Allow'))
  }
  $stream = [IO.FileStream]::new($full, [IO.FileMode]::CreateNew, [Security.AccessControl.FileSystemRights]::Write, [IO.FileShare]::None, 4096, [IO.FileOptions]::None, $security)
  $stream.Dispose()
}
$acl = [IO.File]::GetAccessControl($full, [Security.AccessControl.AccessControlSections]'Owner,Access')
if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid) { throw 'Private file must belong to the current user' }
foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
  if ($rule.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and $rule.IdentityReference.Value -notin @($sid, 'S-1-5-18')) {
    throw 'Private file grants access to another identity. Copy it into the initialized remote client credentials directory.'
  }
}
