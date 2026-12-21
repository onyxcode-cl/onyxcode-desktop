// The process reads an already authorized capture from stdin. No image data in argv or on disk.
// Reject oversized results rather than truncating a possible duplicate of the requested label.
export const windowsReaderScript = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
try {
  $inputImage = [Console]::In.ReadToEnd()
  if (!$inputImage -or $inputImage.Length -gt 16777216) { exit 1 }
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $ocr = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
  $decoderType = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Foundation,ContentType=WindowsRuntime]
  $bitmapType = [Windows.Graphics.Imaging.SoftwareBitmap,Windows.Foundation,ContentType=WindowsRuntime]
  $resultType = [Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
  $engine = $ocr::TryCreateFromUserProfileLanguages()
  if (!$engine) { exit 1 }

  $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetGenericArguments().Length -eq 1 -and
    $_.GetParameters().Length -eq 1 -and $_.GetParameters()[0].ParameterType.Name.StartsWith('IAsyncOperation')
  } | Select-Object -First 1
  function Wait-WinRTResult($operation, $type) {
    $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
    return $task.GetAwaiter().GetResult()
  }
  $memory = [IO.MemoryStream]::new([Convert]::FromBase64String($inputImage), $false)
  $stream = [IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($memory)
  $decoder = Wait-WinRTResult ($decoderType::CreateAsync($stream)) $decoderType
  $w = $decoder.PixelWidth
  $h = $decoder.PixelHeight
  $max = $ocr::MaxImageDimension
  if (!$w -or !$h -or $w -gt $max -or $h -gt $max -or $w * $h -gt 16777216) { exit 1 }
  $format = [Windows.Graphics.Imaging.BitmapPixelFormat,Windows.Foundation,ContentType=WindowsRuntime]::Bgra8
  $alpha = [Windows.Graphics.Imaging.BitmapAlphaMode,Windows.Foundation,ContentType=WindowsRuntime]::Premultiplied
  $bitmap = Wait-WinRTResult ($decoder.GetSoftwareBitmapAsync($format, $alpha)) $bitmapType
  $result = Wait-WinRTResult ($engine.RecognizeAsync($bitmap)) $resultType

  $lines = $result.Lines
  if ($lines.Count -gt 350) { exit 1 }
  $rows = @(foreach ($line in $lines) {
    $text = $line.Text.Trim()
    if (!$text -or !$line.Words.Count) { continue }
    if ($text.Length -gt 256) { exit 1 }
    $left = $w
    $top = $h
    $right = $bottom = 0
    foreach ($word in $line.Words) {
      $box = $word.BoundingRect
      $left = [Math]::Min([double]$left, $box.X)
      $top = [Math]::Min([double]$top, $box.Y)
      $right = [Math]::Max([double]$right, $box.X + $box.Width)
      $bottom = [Math]::Max([double]$bottom, $box.Y + $box.Height)
    }
    [PSCustomObject]@{
      text = $text
      x = $left / $w
      y = $top / $h
      width = ($right - $left) / $w
      height = ($bottom - $top) / $h
    }
  })
  [Console]::Write((ConvertTo-Json -InputObject $rows -Depth 3 -Compress))
} catch {
  exit 1
} finally {
  if ($bitmap) { $bitmap.Dispose() }
  if ($stream) { $stream.Dispose() }
  if ($memory) { $memory.Dispose() }
}
`
