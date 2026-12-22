param(
    [int]$Port = 8090
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$DataDir = Join-Path $Root "data"
$StateFile = Join-Path $DataDir "store.json"
if (-not (Test-Path $DataDir)) {
    New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
}

$MimeTypes = @{
    ".html" = "text/html; charset=utf-8"
    ".css"  = "text/css; charset=utf-8"
    ".js"   = "application/javascript; charset=utf-8"
    ".json" = "application/json; charset=utf-8"
    ".svg"  = "image/svg+xml"
    ".png"  = "image/png"
    ".jpg"  = "image/jpeg"
    ".jpeg" = "image/jpeg"
    ".webp" = "image/webp"
    ".ico"  = "image/x-icon"
}

function Send-Json($Response, [int]$StatusCode, $Object) {
    $json = $Object | ConvertTo-Json -Depth 15 -Compress
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
    $Response.StatusCode = $StatusCode
    $Response.ContentType = "application/json; charset=utf-8"
    $Response.Headers.Add("Cache-Control", "no-store")
    $Response.ContentLength64 = $bytes.Length
    $Response.OutputStream.Write($bytes, 0, $bytes.Length)
    $Response.OutputStream.Close()
}

function Read-StoreState() {
    if (-not (Test-Path $StateFile)) { return $null }
    $raw = [System.IO.File]::ReadAllText($StateFile, [System.Text.Encoding]::UTF8)
    if ([string]::IsNullOrWhiteSpace($raw)) { return $null }
    return ($raw | ConvertFrom-Json)
}

function Write-StoreState($StateObj) {
    $json = $StateObj | ConvertTo-Json -Depth 15 -Compress
    [System.IO.File]::WriteAllText($StateFile, $json, [System.Text.Encoding]::UTF8)
}

function Get-SanitizedState($StateObj) {
    if ($null -eq $StateObj) { return $null }
    $copy = ($StateObj | ConvertTo-Json -Depth 15 -Compress) | ConvertFrom-Json
    if ($copy.PSObject.Properties['adminPin']) { $copy.PSObject.Properties.Remove('adminPin') }
    if ($copy.verification -and $copy.verification.PSObject.Properties['apiKey']) {
        $copy.verification.apiKey = ""
    }
    if ($copy.transactions) {
        foreach ($tx in $copy.transactions) {
            if ($tx.PSObject.Properties['slipPreview']) { $tx.slipPreview = "" }
        }
    }
    return $copy
}

$Listener = New-Object System.Net.HttpListener
$Prefix = "http://localhost:$Port/"
$Listener.Prefixes.Add($Prefix)
$Listener.Start()

Write-Host "==========================================================" -ForegroundColor Green
Write-Host " MUSIC IN THE GARDEN (Full Band Voting) Server Running!" -ForegroundColor Green
Write-Host " All Tabs   : $Prefix" -ForegroundColor Cyan
Write-Host " Vote Mode  : ${Prefix}?mode=vote" -ForegroundColor Cyan
Write-Host " Admin Mode : ${Prefix}?mode=admin" -ForegroundColor Cyan
Write-Host " Stage Mode : ${Prefix}?mode=stage" -ForegroundColor Cyan
Write-Host " Press Ctrl+C to stop." -ForegroundColor Yellow
Write-Host "==========================================================" -ForegroundColor Green

try {
    while ($Listener.IsListening) {
        $Context = $Listener.GetContext()
        $Request = $Context.Request
        $Response = $Context.Response

        try {
            $Path = $Request.Url.AbsolutePath

            # API 1: State Persistence (/api/state) matching Vercel api/state.js contract
            if ($Path -eq "/api/state") {
                $adminPinHeader = [string]$Request.Headers["x-admin-pin"]

                if ($Request.HttpMethod -eq "GET") {
                    $cur = Read-StoreState
                    if ($null -eq $cur) {
                        Send-Json $Response 200 @{ initialized = $false; storage = "local-json" }
                        continue
                    }
                    $expectedPin = if ($cur.adminPin) { [string]$cur.adminPin } else { "1234" }
                    $isAdmin = (-not [string]::IsNullOrEmpty($adminPinHeader)) -and ($adminPinHeader -eq $expectedPin)
                    $outState = if ($isAdmin) { $cur } else { Get-SanitizedState $cur }
                    Send-Json $Response 200 @{ initialized = $true; isAdmin = $isAdmin; storage = "local-json"; state = $outState }
                    continue
                }

                if ($Request.HttpMethod -eq "POST") {
                    $reader = New-Object System.IO.StreamReader($Request.InputStream, [System.Text.Encoding]::UTF8)
                    $body = $reader.ReadToEnd()
                    $reader.Close()
                    $payload = $body | ConvertFrom-Json
                    $action = if ($payload.action) { [string]$payload.action } else { "legacy" }
                    $cur = Read-StoreState

                    if ($action -eq "init_seed") {
                        if ($null -ne $cur) {
                            Send-Json $Response 200 @{ ok = $true; initialized = $true; storage = "local-json"; state = (Get-SanitizedState $cur) }
                            continue
                        }
                        Write-StoreState $payload.state
                        Send-Json $Response 200 @{ ok = $true; initialized = $true; storage = "local-json"; state = (Get-SanitizedState $payload.state) }
                        continue
                    }

                    if ($action -eq "admin_login") {
                        $expectedPin = if ($cur -and $cur.adminPin) { [string]$cur.adminPin } else { "1234" }
                        if ([string]$payload.pin -ne $expectedPin) {
                            Send-Json $Response 401 @{ ok = $false; error = "รหัส PIN ไม่ถูกต้อง" }
                            continue
                        }
                        Send-Json $Response 200 @{ ok = $true; storage = "local-json"; state = $cur }
                        continue
                    }

                    if ($action -eq "submit_vote") {
                        $txIn = $payload.tx
                        $band = $cur.bands | Where-Object { $_.id -eq $txIn.bandId } | Select-Object -First 1
                        if ($null -eq $band) {
                            Send-Json $Response 400 @{ ok = $false; error = "ไม่พบวง Full Band ที่เลือก" }
                            continue
                        }
                        $cleanRef = if ($txIn.transRef) { ([string]$txIn.transRef).Trim().ToUpperInvariant() } else { "" }
                        $cleanHash = if ($txIn.imageHash) { ([string]$txIn.imageHash).Trim() } else { "" }
                        $dup = $cur.transactions | Where-Object {
                            $_.status -ne "rejected" -and (
                                ($cleanRef -ne "" -and $_.transRef -and ([string]$_.transRef).ToUpperInvariant() -eq $cleanRef) -or
                                ($cleanHash -ne "" -and $_.imageHash -and [string]$_.imageHash -eq $cleanHash)
                            )
                        } | Select-Object -First 1
                        if ($null -ne $dup) {
                            Send-Json $Response 409 @{ ok = $false; error = "สลิปนี้ถูกใช้งานไปแล้ว (โหวตให้วง $($dup.bandName))"; duplicate = $true }
                            continue
                        }

                        $newTx = [PSCustomObject]@{
                            id = "tx_$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())_$(Get-Random -Minimum 1000 -Maximum 9999)"
                            createdAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                            bandId = $band.id
                            bandName = $band.name
                            voterName = if ($txIn.voterName) { [string]$txIn.voterName } else { "แฟนคลับในสวน" }
                            shoutout = [string]$txIn.shoutout
                            amount = [int]$txIn.amount
                            votes = [int]$txIn.votes
                            packageName = [string]$txIn.packageName
                            bankName = [string]$txIn.bankName
                            bankShort = [string]$txIn.bankShort
                            transRef = $cleanRef
                            imageHash = $cleanHash
                            slipPreview = [string]$txIn.slipPreview
                            status = if ($txIn.status -eq "pending") { "pending" } else { "approved" }
                            verifyMethod = [string]$txIn.verifyMethod
                            note = ""
                        }
                        $cur.transactions = @($newTx) + @($cur.transactions)
                        if ($newTx.status -eq "approved") {
                            $band.votes = [int]$band.votes + [int]$newTx.votes
                        }
                        Write-StoreState $cur
                        Send-Json $Response 200 @{ ok = $true; storage = "local-json"; tx = $newTx; state = (Get-SanitizedState $cur) }
                        continue
                    }

                    if ($action -eq "admin_save" -or $action -eq "admin_reset") {
                        $expectedPin = if ($cur -and $cur.adminPin) { [string]$cur.adminPin } else { "1234" }
                        if ($adminPinHeader -ne $expectedPin) {
                            Send-Json $Response 401 @{ ok = $false; error = "ไม่ได้รับอนุญาต กรุณาเข้าสู่ระบบแอดมินใหม่" }
                            continue
                        }
                        Write-StoreState $payload.state
                        Send-Json $Response 200 @{ ok = $true; storage = "local-json"; state = $payload.state }
                        continue
                    }

                    Send-Json $Response 400 @{ ok = $false; error = "Unknown action" }
                    continue
                }
            }

            # API 2: SlipOK / EasySlip Proxy (/api/verify-slip)
            if ($Path -eq "/api/verify-slip" -and $Request.HttpMethod -eq "POST") {
                $reader = New-Object System.IO.StreamReader($Request.InputStream, [System.Text.Encoding]::UTF8)
                $bodyRaw = $reader.ReadToEnd()
                $reader.Close()
                $payload = $bodyRaw | ConvertFrom-Json

                $qrData = [string]$payload.qrData
                $expectedAmount = [double]$payload.expectedAmount
                $provider = [string]$payload.provider
                $apiKey = if ($payload.apiKey) { [string]$payload.apiKey } else { $env:SLIP_API_KEY }
                $branchId = if ($payload.branchId) { [string]$payload.branchId } else { $env:SLIPOK_BRANCH_ID }

                if (-not $qrData) {
                    Send-Json $Response 400 @{ verified = $false; error = "Missing qrData payload" }
                    continue
                }
                if (-not $apiKey) {
                    Send-Json $Response 400 @{ verified = $false; error = "ยังไม่ได้ระบุ API Key ในหน้าตั้งค่าแอดมินหรือตัวแปร SLIP_API_KEY" }
                    continue
                }

                if ($provider -eq "easyslip") {
                    $uri = "https://developer.easyslip.com/api/v1/verify?payload=" + [Uri]::EscapeDataString($qrData)
                    $res = Invoke-RestMethod -Uri $uri -Method Get -Headers @{ Authorization = "Bearer $apiKey" } -TimeoutSec 15
                    $amt = [double]$res.data.amount.amount
                    if ($amt -lt $expectedAmount) {
                        Send-Json $Response 400 @{ verified = $false; error = "ยอดเงินบนสลิป ($amt บาท) น้อยกว่ายอดแพ็กเกจ ($expectedAmount บาท)" }
                        continue
                    }
                    Send-Json $Response 200 @{ verified = $true; amount = $amt; transRef = $res.data.transRef; raw = $res.data }
                    continue
                } else {
                    if (-not $branchId) {
                        Send-Json $Response 400 @{ verified = $false; error = "ยังไม่ได้ระบุ SlipOK Branch ID" }
                        continue
                    }
                    $uri = "https://api.slipok.com/api/line/apikey/$branchId"
                    $reqBody = @{ data = $qrData; log = $true } | ConvertTo-Json -Compress
                    $res = Invoke-RestMethod -Uri $uri -Method Post -Headers @{ "x-authorization" = $apiKey } -ContentType "application/json" -Body $reqBody -TimeoutSec 15
                    if (-not $res.success) {
                        Send-Json $Response 400 @{ verified = $false; error = "SlipOK ปฏิเสธสลิป" }
                        continue
                    }
                    $amt = [double]$res.data.amount
                    if ($amt -lt $expectedAmount) {
                        Send-Json $Response 400 @{ verified = $false; error = "ยอดเงินบนสลิป ($amt บาท) น้อยกว่ายอดแพ็กเกจ ($expectedAmount บาท)" }
                        continue
                    }
                    Send-Json $Response 200 @{ verified = $true; amount = $amt; transRef = $res.data.transRef; raw = $res.data }
                    continue
                }
            }

            # Static File Serving
            $RelPath = $Path.TrimStart("/")
            if ([string]::IsNullOrWhiteSpace($RelPath)) { $RelPath = "index.html" }
            $SafeRel = $RelPath -replace "/", "\"
            $FullPath = [System.IO.Path]::GetFullPath((Join-Path $Root $SafeRel))

            if (-not $FullPath.StartsWith($Root, [System.StringComparison]::OrdinalIgnoreCase)) {
                $Response.StatusCode = 403
                $Response.Close()
                continue
            }

            if (Test-Path $FullPath -PathType Leaf) {
                $ext = [System.IO.Path]::GetExtension($FullPath).ToLowerInvariant()
                $contentType = if ($MimeTypes.ContainsKey($ext)) { $MimeTypes[$ext] } else { "application/octet-stream" }
                $bytes = [System.IO.File]::ReadAllBytes($FullPath)
                $Response.StatusCode = 200
                $Response.ContentType = $contentType
                $Response.Headers.Add("Cache-Control", "no-cache")
                $Response.ContentLength64 = $bytes.Length
                $Response.OutputStream.Write($bytes, 0, $bytes.Length)
                $Response.OutputStream.Close()
            } else {
                $Response.StatusCode = 404
                $notFound = [System.Text.Encoding]::UTF8.GetBytes("404 Not Found")
                $Response.OutputStream.Write($notFound, 0, $notFound.Length)
                $Response.OutputStream.Close()
            }
        } catch {
            try {
                Send-Json $Response 500 @{ verified = $false; ok = $false; error = $_.Exception.Message }
            } catch {}
        }
    }
} finally {
    $Listener.Stop()
    $Listener.Close()
}
