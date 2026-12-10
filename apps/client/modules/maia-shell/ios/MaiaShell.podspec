Pod::Spec.new do |s|
  s.name           = 'MaiaShell'
  s.version        = '0.0.0'
  s.summary        = 'The native host of the Maia web UI on iOS.'
  s.description    = 'Serves the web export at maia://app/, answers its shell bridge and keeps the paired credential in the Keychain.'
  s.author         = 'Maia OS'
  s.homepage       = 'https://github.com/vllnt/maia'
  s.license        = 'MIT'
  s.platforms      = { :ios => '16.4' }
  s.source         = { git: 'https://github.com/vllnt/maia.git' }
  s.static_framework = true
  s.swift_version  = '5.9'
  s.dependency 'ExpoModulesCore'
  s.frameworks     = 'CryptoKit', 'Security', 'UniformTypeIdentifiers', 'UserNotifications', 'WebKit'
  s.source_files   = '**/*.swift'
end
