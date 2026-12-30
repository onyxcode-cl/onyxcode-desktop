import type { Messages } from '../index'
import type { wizard as es } from '../es/wizard'

export const wizard = {
  'wizard.header': 'Connect your AI · Step {step} of {total}',
  'wizard.skip': 'Skip',
  'wizard.back': 'Back',
  'wizard.tryExample': 'Try an example',
  'wizard.sampleTask': 'Create a folder called “My first task” on the Desktop and put a text file with a greeting inside it.',
  'wizard.start': 'Get started',
  'wizard.continue': 'Continue',
  'wizard.stepTitle.bundled': 'Everything is ready',
  'wizard.stepTitle.install': 'The AI program is missing',
  'wizard.stepTitle.auth': 'Connect your AI',
  'wizard.stepTitle.model': 'Choose your model',
  'wizard.stepTitle.modes': 'How you can use it',
  'wizard.stepTitle.modes.win': 'How you can use it',
  'wizard.stepTitle.permissions': 'Permissions on your Mac',
  'wizard.fullControl': 'Full Mac control',
  'wizard.fullControl.win': 'Full PC control',
  'wizard.fullControlShort': 'Full control',
  'wizard.connectTasksNotice':
    'Any of these services works in every mode. Only {tasks} with “One folder” requires Go or the free models; to use another service there, choose {fullControl}.',
  'wizard.connectTasksNotice.win': 'Any of these services works in every mode.',
  'wizard.connectTermsNotice': 'Follow the terms of the AI services you connect, including Zen and Go if you use them.',

  'wizard.opencode.bundledLead': '{app} includes its own engine (Lazunox Motor), so there is nothing to install.',
  'wizard.opencode.included': 'Built in: Lazunox Motor{version}',
  'wizard.opencode.starting': 'Starting Lazunox Motor…',
  'wizard.opencode.running': 'Lazunox Motor is running.',
  'wizard.opencode.externalStarting': 'Starting the external engine…',
  'wizard.opencode.externalRunning': 'The external engine is running.',
  'wizard.opencode.externalInstall': 'How to install a compatible external CLI',
  'wizard.opencode.ownCliHint': 'If you already have a compatible external CLI, you can select it here.',
  'wizard.opencode.useMyCli': 'Use a program I already have…',
  'wizard.opencode.retry': 'Try again',
  'wizard.opencode.leadFound': '{app} detected an external engine on this Mac.',
  'wizard.opencode.leadFound.win': '{app} detected an external engine on this PC.',
  'wizard.opencode.leadMissing': 'Reinstall {app} to restore Lazunox Motor on this Mac. You can also choose a compatible external CLI.',
  'wizard.opencode.leadMissing.win': 'Reinstall {app} to restore Lazunox Motor on this PC. You can also choose a compatible external CLI.',
  'wizard.opencode.searching': 'Looking for Lazunox Motor…',
  'wizard.opencode.foundTitle': 'External engine found{version}',
  'wizard.opencode.versionSuffix': ' (version {version})',
  'wizard.opencode.versionMismatch': 'This version of {app} was tested with Lazunox Motor {sdk}. Other versions may behave differently.',
  'wizard.opencode.notFound': 'Lazunox Motor was not found.',
  'wizard.opencode.installHint':
    'This command installs the third-party tool shown below. {app} only copies the command. Review it before pasting it into Terminal.',
  'wizard.opencode.installHint.win':
    'This command installs the third-party tool shown below and requires Node.js. {app} only copies the command. Review it before pasting it into PowerShell.',
  'wizard.opencode.copied': 'Command copied',
  'wizard.opencode.copyInstall': 'Copy install command',
  'wizard.opencode.openDocs': 'Open instructions',
  'wizard.opencode.pickBinary': 'Choose the program…',

  'wizard.auth.lead': 'The AI needs a model to answer. You can start right now, with no account or card.',
  'wizard.auth.freeTitle': 'Start for free',
  'wizard.auth.free': 'Free',
  'wizard.auth.freeChosen': 'Free model chosen',
  'wizard.auth.freeDescription':
    'No account, key or card needed. The AI service may change availability and usage limits. You can switch models in Settings › Models.',
  'wizard.auth.freeUse': 'Use the free model',
  'wizard.auth.freeUnavailable': 'No free models are available right now. Try another service or try again later.',
  'wizard.auth.paid': 'Subscription',
  'wizard.auth.goConnected': 'Go connected',
  'wizard.auth.goDescription':
    'Paid subscription with open models for coding. Use it only if you already have one: copy your access key and paste it here. It is stored only for {app}, in a protected place on your computer.',
  'wizard.auth.getKey': 'Get my access key',
  'wizard.auth.learnGo': 'Learn about Go',
  'wizard.auth.otherTitle': 'Another AI service',
  'wizard.auth.otherDescription': 'Use another AI service’s access key, or sign in with your account.',
  'wizard.auth.waitingServer': 'Waiting for the AI to finish starting… If it takes too long, close and reopen {app}.',
  'wizard.auth.catalogError': 'Couldn’t load the list of AI services: {error}',
  'wizard.auth.loadingProviders': 'Loading AI services…',
  'wizard.auth.noOthers': 'No other AI services are available right now.',
  'wizard.auth.providerConnected': '{name} connected',

  'wizard.model.lead':
    'This is the model (the “brain”) that will answer in your chats and tasks when you don’t pick another. You can change it any time in Settings › Models.',
  'wizard.model.default': 'Default model',

  'wizard.modes.lead': 'Switch modes from the sidebar (⌃Tab cycles through all four).',
  'wizard.modes.lead.win': 'Switch modes from the sidebar (Ctrl+Tab cycles through all three).',
  'wizard.modes.chat': 'General conversations with the model, without touching your files.',
  'wizard.modes.code': 'A coding agent that works on your project folder.',
  'wizard.modes.tasks': 'Autonomous tasks on your documents and folders, with permissions you approve.',
  'wizard.modes.routines': 'Scheduled tasks that run on their own at the time you choose.',

  'wizard.permissions.lead': '{app} doesn’t ask for any special macOS permissions when you start.',
  'wizard.permissions.intro': 'Only if you turn on “{mode}” in a task will macOS ask for two permissions:',
  'wizard.permissions.accessibility': 'Accessibility',
  'wizard.permissions.accessibilityHint': '(to move the mouse, click, and type) and',
  'wizard.permissions.screen': 'Screen Recording',
  'wizard.permissions.screenHint': '(to see what is on screen).',
  'wizard.permissions.review': 'You can review or remove them in System Settings › Privacy & Security.',
  'wizard.stepTitle.setup': 'All set',
  'wizard.setup.lead':
    'The tools that are still missing finish installing on their own while you use {app}. Anything you left for later (like permissions) can be turned on from Settings › Diagnostics › “Install or turn on pieces”. You can start now.',
  'wizard.setup.lead.win':
    'The tools that are still missing finish installing on their own while you use {app}. If anything is still pending, you will see it in Settings › Diagnostics › “Install or turn on pieces”. You can start now.',
  'wizard.welcome.title': 'Welcome to {app}',
  'wizard.welcome.tagline': 'An AI assistant that chats with you and does tasks on your own computer.',
  'wizard.welcome.madeBy': 'Made by {maker}',
  'wizard.perms.restart.title': 'Already enabled Screen Recording?',
  'wizard.perms.restart.body':
    'If macOS asked you to reopen {app}, save your work and restart the app. Otherwise, use the permissions button to review access.',
  'wizard.perms.restart.button': 'Restart {app}',
  'wizard.perms.location.translocated':
    '{app} is running from a temporary macOS location (App Translocation), so permissions are not saved properly. Move {app} to the Applications folder, quit it and open it from there.',
  'wizard.perms.location.volume':
    '{app} is running from the installer (.dmg). Drag {app} to the Applications folder, eject the installer, quit it and open it from Applications.',
  'wizard.perms.help.toggle': "Permissions won't turn on",
  'wizard.perms.help.previous': 'If you already granted access, macOS may still recognize an earlier version of {app}.',
  'wizard.perms.help.intro':
    'Open {app} from Applications. If the switch is already on, reopen the app. After an update, macOS may still associate the permission with an earlier signature.',
  'wizard.perms.help.repair':
    'If the problem persists, review which {app} permissions can be reset. You will see a confirmation before anything changes.',
  'wizard.perms.help.review': 'Repair permissions…',
  'wizard.perms.confirm.title': 'Reset pending permissions for {app}?',
  'wizard.perms.confirm.both': 'Accessibility and Screen Recording',
  'wizard.perms.confirm.accessibility': 'Accessibility',
  'wizard.perms.confirm.screen': 'Screen Recording',
  'wizard.perms.confirm.detail':
    'This clears the macOS decision for {permissions} for {app} only. You will need to grant access again. Other permissions and apps stay unchanged.',
  'wizard.perms.confirm.reset': 'Reset',
  'wizard.perms.result.working': 'Checking pending permissions…',
  'wizard.perms.result.reset': 'The permissions that were still pending were reset. Check current access in Privacy & Security.',
  'wizard.perms.result.partial': 'Only Accessibility was reset. Check which permissions are still needed in Privacy & Security.',
  'wizard.perms.result.unavailable':
    'No permissions were reset. Return to the {app} window and check permissions again. If needed, open the app from Applications.',
  'wizard.perms.result.failed':
    'macOS could not reset access. In Privacy & Security, remove {app} from the list for the missing permission and add it again from Applications.',
  'wizard.perms.result.busy': 'Another request is in progress. Finish it before trying again.',
  'wizard.perms.help.restart': 'Restart {app}',
  'preflight.laterHint':
    'Anything you leave for later can be installed or turned on from Settings › Diagnostics › “Install or turn on pieces”.',
  'settings.diag.components.open': 'Install or turn on pieces',
  'preflight.step.install': 'Step {n} of {total} · Install what is needed',
  'preflight.step.perms': 'Step {n} of {total} · macOS permissions',
  'preflight.acceptAll': 'Accept all and install',
  'preflight.acceptAll.subtitle': 'One click and {app} downloads and installs everything it needs. Or choose what to install.',
  'preflight.acceptAll.size':
    'About {size} will be downloaded in total, from GitHub and nodejs.org; it is verified as authentic and asks for no administrator password.',
  'preflight.acceptAll.size.win':
    'About {size} will be downloaded in total, from GitHub and nodejs.org; files are verified as authentic. Lazunox asks for administrator permission only to install or update WSL.',
  'preflight.firstRun.subtitle':
    '{app} automatically prepares missing tools. You can see their progress here and continue while they finish.',
  'preflight.acceptAll.progress': '{done} of {total} ready',
  'preflight.custom.show': 'Choose what to install',
  'preflight.custom.hide': 'Back to the single button',
  'preflight.state.click': 'Needs your click',
  'preflight.perms.title': 'macOS permissions',
  'preflight.perms.intro':
    'Accessibility lets {app} move the mouse and type for you; Screen Recording lets it see what is on screen. Access to your files is optional. Each button opens the right panel in System Settings.',
  'preflight.perms.note':
    'macOS permissions are turned on by hand, when you need them. You can leave them for later: they are asked for when you use “Full control” or from Settings › Diagnostics.',
  'preflight.c.trust': 'Trust the {app} signature',
  'preflight.hint.trust.missing':
    'Lets macOS trust this certificate for code signing. This may help preserve permissions when {app} updates. macOS may ask for your password.',
  'preflight.hint.trust.denied': 'A macOS rule rejects this signature. You can review it in Keychain Access.',
  'preflight.hint.trust.custom': 'This certificate has custom rules. Review them in Keychain Access to preserve them.',
  'preflight.hint.trust.unknown': 'Could not read the signature trust settings. Check again in Settings › Diagnostics.',
  'preflight.error.trust': 'Could not confirm the change. Check again in Settings › Diagnostics.',
  'preflight.size.zero': 'Nothing is downloaded: only the signature is registered, and macOS asks for your password once.',
  'settings.diag.trust.title': 'Trust in the {app} signature',
  'settings.diag.trust.desc':
    'The {app} certificate is trusted for code signing. After an update, macOS may ask you to grant some permissions again.',
  'settings.diag.trust.remove': 'Remove trust in the {app} signature',
  'settings.diag.trust.removing': 'Removing…',
  'settings.diag.trust.failed': 'Could not confirm the change. Check the signature again.',
  'preflight.title': 'Getting {app} ready',
  'preflight.subtitle.blocking': 'Something essential is missing for {app} to work. You can fix it here.',
  'preflight.subtitle.optional':
    'You can already use {app}. Something optional is still pending: sort it out now or leave it for later (it is also in Settings › Diagnostics).',
  'preflight.subtitle.optional.pick':
    'You can already use {app}. This is optional: check what you want and install it now, or leave it for later (it is also in Settings › Diagnostics).',
  'preflight.checking': 'Checking your computer…',
  'preflight.size': 'About {size} will be downloaded.',
  'preflight.size.none': 'Nothing is checked: nothing will be downloaded.',
  'preflight.size.mb': '{n} MB',
  'preflight.size.gb': '{n} GB',
  'preflight.install': 'Install what is checked',
  'preflight.installing': 'Installing…',
  'preflight.retry': 'Retry',
  'preflight.recheck': 'Check again',
  'preflight.copy': 'Copy details',
  'preflight.copied': 'Details copied',
  'preflight.continueAnyway': 'Later',
  'preflight.continue': 'Continue',
  'preflight.continueBackground': 'Continue while it finishes',
  'preflight.cannotSkip': 'This cannot be skipped: {app} does not work without it.',
  'preflight.allReady': 'All set.',
  'preflight.engine.pick': 'Choose engine…',
  'preflight.perms.grant': 'Grant permissions',
  'preflight.perms.showApp': 'Show {app}',
  'preflight.perms.guide':
    'If {app} is missing from the list, choose “Show {app}” and drag it from Finder. Check the selection when you return.',
  'preflight.state.ready': 'Ready',
  'preflight.state.missing': 'Missing',
  'preflight.state.downloading': 'Installing…',
  'preflight.state.failed': 'Failed',
  'preflight.state.pending': 'Pending',
  'preflight.progress': '{pct} %',
  'preflight.version': 'version {v}',
  'preflight.c.storage': 'Data folder',
  'preflight.c.disk': 'Disk space',
  'preflight.c.engine': 'Agent engine',
  'preflight.c.craft': 'Document designer (ArtCraft)',
  'preflight.c.runtimes': 'Node.js and uv (to connect your email and calendar)',
  'preflight.c.sandbox': 'Overdrive isolated environment',
  'preflight.c.helper': 'Computer control helper',
  'preflight.c.perms': 'macOS permissions',
  'preflight.c.files': 'Access to your files (optional)',
  'preflight.hint.files.denied':
    'Let {app} read your folders without asking folder by folder (Documents, Desktop, Downloads…). It is a broad permission: you can leave it off and {app} will ask you for each folder. After turning it on, macOS may ask you to restart {app}.',
  'preflight.hint.files.unknown':
    'Full Disk Access could not be checked. It is optional: if you leave it off, {app} will ask you for each folder.',
  'preflight.files.open': 'Open System Settings',
  'preflight.files.restart': 'Restart {app}',
  'preflight.c.location': 'App location',
  'preflight.hint.engine.not-found':
    'The engine that ships with the app was not found. Reinstall {app} from the installer or choose an engine that is already installed.',
  'preflight.hint.engine.not-responding':
    'The engine is there but does not respond. Reinstall {app} from the installer or choose another engine.',
  'preflight.hint.craft.missing':
    'Optional, to create and view Word, Excel, PowerPoint and PDF files with good design. Downloaded from GitHub (about {mb} MB) and verified before use.',
  'preflight.hint.craft.incomplete':
    'Some pieces are missing or damaged; they are downloaded again (about {mb} MB) and verified before use.',
  'preflight.hint.runtimes.missing':
    'Two small programs used by the email, calendar and files connectors. Downloaded once (about {mb} MB) from nodejs.org and github.com and checked to be the genuine files before use. It does not ask for an administrator password. Everything else works without them.',
  'preflight.hint.runtimes.broken':
    'Some pieces are missing or damaged; they are downloaded again (about {mb} MB) from nodejs.org and github.com and verified before use.',
  'preflight.hint.sandbox.needsSetup':
    'Optional, only for Overdrive. Set up once (about 2 GB of disk), using what the app already includes.',
  'preflight.hint.sandbox.broken':
    'Optional, only for Overdrive. The environment is damaged; it is set up again from what the app includes.',
  'preflight.hint.sandbox.other':
    'Needs Windows features turned on (WSL or virtualization). The steps are in Overdrive; you can continue and do it later.',
  'preflight.hint.helper.not-found': 'The {app} control helper was not found. Reinstall the app to be able to control the computer.',
  'preflight.hint.perms.both':
    'Review Device Control and Data Access (Accessibility) first, then Screen Recording. Each click checks one permission.',
  'preflight.hint.perms.accessibility': 'Check Device Control and Data Access (Accessibility) in Privacy & Security.',
  'preflight.hint.perms.both-adhoc':
    'This copy of {app} has a local signature that changes with each build. Enabled switches may belong to an older version. Review Device Control and Data Access (Accessibility) first, then Screen Recording.',
  'preflight.hint.perms.accessibility-adhoc':
    'This copy of {app} has a local signature that changes with each build. Review Device Control and Data Access (Accessibility) for this version.',
  'preflight.hint.perms.screen': 'Accessibility is ready. Check Screen Recording for {app}.',
  'preflight.hint.perms.screen-adhoc':
    'Accessibility is ready. The local signature of {app} changes with each build. Check Screen Recording for this version.',
  'preflight.hint.perms.both-helper':
    'The app and its control helper see different permissions. Grant only the missing permission. If both are on, quit and reopen {app} from Applications.',
  'preflight.hint.perms.accessibility-helper':
    'The app sees Accessibility access, but its helper cannot control the computer yet. Check access for this copy.',
  'preflight.hint.perms.screen-helper':
    'The app sees Screen Recording access, but its helper cannot see the screen yet. Check access for this copy.',
  'preflight.hint.perms.unknown': 'The permissions could not be checked. Press “Check again”.',
  'preflight.hint.location.translocated':
    '{app} is running from a temporary macOS location, so permissions are not saved properly. Move it to Applications and open it from there.',
  'preflight.hint.location.volume':
    '{app} is running from the installer (.dmg). Drag it to Applications, eject the installer and open it from there.',
  'preflight.hint.location.elsewhere':
    '{app} is not in the Applications folder. Drag it there and open it from there: that way macOS remembers the permissions and it can update itself.',
  'preflight.hint.disk.low-space': 'There is not enough free space to install what is missing. Free up disk space or leave it for later.',
  'preflight.hint.storage.not-writable':
    '{app} cannot write to its data folder. Check your user permissions on that folder and press “Retry”.',
  'preflight.hint.generic.essential': 'This component is missing and {app} needs it.',
  'preflight.hint.generic.optional': 'This notice does not stop you from using {app}.',
  'preflight.error.engine': 'The engine could not be restarted. Reinstall {app} from the installer.',
  'autoinstall.running': 'Preparing tools… {pct}%',
  'autoinstall.waiting': 'The download failed. {app} will try again by itself in a few minutes.',
  'autoinstall.offline': 'No internet. {app} will prepare the tools when the connection is back.',
  'autoinstall.nodisk': 'There is not enough space to prepare the tools. Free up some space and press “Retry”.',
  'autoinstall.hide': 'Hide notice',
  'autoinstall.state.running': 'Preparing… {pct}%',
  'preflight.failed.title': '“{name}” could not be installed',
  'settings.diag.components.title': 'Component status',
  'settings.diag.components.desc': 'What is ready and what is missing for {app} to work. It is also included in the exported report.',
  'settings.diag.components.recheck': 'Check again',
  'settings.diag.components.checking': 'Checking…',
  'settings.diag.components.error': 'The components could not be checked.',
  'wizard.auth.engineFailed': 'The AI couldn’t start. Press “Retry”; if it stays the same, reinstall {app}.',
  'wizard.setup.permsLater':
    'macOS permissions: only if you use “{mode}”, {app} will ask for them at that moment. There is nothing to do now.',
  'wizard.example.title': 'Try an example',
  'wizard.example.body': 'See how it works with a sample task already written: “{sample}” You only have to send it.',
  'wizard.welcome.start': 'Get started',
  'wizard.welcome.step': 'Step 1 of {total}',
  'wizard.welcome.greetingNote': 'A few short steps: install what is needed and connect your AI. You can start for free.',
  'wizard.welcome.greetingNote.connect': 'Next, connect your AI. You can start for free.',
  'wizard.welcome.greetingNote.perms':
    'A few short steps: install what is needed, turn on permissions (Mac only) and connect your AI. You can start for free.',
  'wizard.auth.moreWays': 'Other ways to connect',
  'preflight.wsl.notice': 'Lazunox will install WSL for Overdrive. Windows will ask for permission',
  'preflight.wsl.uac':
    'Permission to install WSL was not granted. Choose “Retry” and accept the Windows prompt; if it asks for an administrator password, ask someone who has it. You can keep using Lazunox; Overdrive remains pending. As a last resort, install WSL from the Microsoft Store or run “wsl --install --no-distribution” in an administrator terminal.',
  'preflight.wsl.error':
    'Windows could not install or update WSL. Choose “Retry”. You can keep using Lazunox; Overdrive remains pending. As a last resort, install WSL from the Microsoft Store or run “wsl --install --no-distribution” (or “wsl --update”) in an administrator terminal.',
  'preflight.wsl.hash': 'The WSL download does not match the expected official file and was discarded without running it. Choose “Retry”.',
  'preflight.wsl.blocked': 'WSL setup is not allowed on this PC. Check the isolated environment notice or contact your administrator.',
  'preflight.wsl.restart':
    'WSL needs Windows to restart to finish. Save your work before restarting. When you open Lazunox after the restart, the isolated environment will be prepared automatically.',
  'preflight.wsl.restartNow': 'Restart now',
  'preflight.wsl.later': 'Later'
} as const satisfies Messages<typeof es>
