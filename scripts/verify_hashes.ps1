$stage3Dir = "c:\Users\dasar\OneDrive\Documents\New folder\stage3-baseline-verify"
$workDir = "c:\Users\dasar\OneDrive\Documents\New folder\smartwill-india"

$files = @(
  "api/_lib/validation/willDataSchema.js",
  "functions/willSnapshotSerializer.cjs",
  "app.html",
  "js/services/pdfGoaSection333.js",
  "js/legal/matrimonialRegime.js",
  "js/legal/titleVerification.js",
  "js/legal/readinessIndex.js",
  "js/wizard/fsm.js",
  "js/wizard/stepper.js",
  "js/wizard/guards.js",
  "js/legal/inheritanceCalculator.js"
)

Write-Host "| Protected File | Certified Stage 3 Baseline SHA-256 | Current Working Tree SHA-256 | Match Status |"
Write-Host "| :--- | :--- | :--- | :--- |"

$allMatch = $true
foreach ($f in $files) {
    $pZip = Join-Path $stage3Dir $f
    $pWork = Join-Path $workDir $f
    
    $hashZip = (Get-FileHash -Algorithm SHA256 -Path $pZip).Hash
    $hashWork = (Get-FileHash -Algorithm SHA256 -Path $pWork).Hash
    
    $isMatch = ($hashZip -eq $hashWork)
    if (!$isMatch) { $allMatch = $false }
    $status = if ($isMatch) { "PASS (100% MATCH)" } else { "MISMATCH" }
    Write-Host "| `$f` | `$hashZip` | `$hashWork` | **$status** |"
}

Write-Host "`nAll Protected Files + Calculator Match Baseline: $allMatch"
