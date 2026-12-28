import type { Messages } from '../index'
import type { errors as es } from '../es/errors'

export const errors = {
  'errors.freePrice': 'We could not confirm that this model is still free. Choose another free model or try again.',
  'errors.freeGuard.title': 'Not sent: we could not confirm it is free',
  'errors.freeGuard.unverified':
    'Lazunox stopped the request before sending it because it could not verify that the model is still free. Choose another free model or select a paid one yourself.',
  'errors.freeGuard.stale':
    'Lazunox did not send the request: it could not update prices and does not know whether this model is still free. Retry in a moment or select another model yourself.',
  'errors.noAi.title': 'You haven’t connected an AI yet',
  'errors.noAi.body':
    'To send messages you need to connect an AI: use the free model, or connect your subscription or another service’s access key. It only takes a minute.',
  'errors.yourAi': 'your AI',
  'errors.loop.title': 'The response was repeating itself',
  'errors.loop.message':
    'The response stopped because it kept repeating without making progress. Ask it to continue from the last useful point.',
  'errors.context.title': 'This conversation is too long',
  'errors.context.message': 'Compact it or start a new conversation to keep going.',
  'errors.modelNotFound.title': 'The selected model isn’t available',
  'errors.modelNotFound.fallbackId': 'the model',
  'errors.modelNotFound.message': '“{id}” doesn’t belong to any connected AI. Choose another model or connect an AI.',
  'errors.auth.title': 'The AI rejected the connection',
  'errors.auth.message': 'The key or session for {provider} is invalid or has expired. Reconnect it in Settings › Models.',
  'errors.quota.title': 'Usage limit reached',
  'errors.quota.message': 'Your AI has reached its usage or quota limit. Wait a few minutes or check your plan.',
  'errors.freeQuota.title': 'This model has reached its free usage limit',
  'errors.freeQuota.wait': 'The service asked you to wait {minutes} min before using this model again.',
  'errors.freeQuota.unknownWait': 'Wait for the service to reset the quota before using this model again.',
  'errors.freeQuota.options':
    'You can choose another free model. The automatic fallback in Settings › Models switches to another free model by itself when this happens.',
  'errors.freeQuota.fallbackTried':
    'The free fallback ({models}) was also tried and did not respond either. Wait for the quota to renew or choose another model.',
  'errors.freeQuota.fallbackNone':
    'The automatic fallback is on, but there is no other free model from the same service to use. Wait for the quota to renew or choose another model.',
  'errors.network.title': 'No connection',
  'errors.network.message': 'Couldn’t reach the AI. Check your internet connection and try again.',
  'errors.unavailable.title': 'The model isn’t responding right now',
  'errors.unavailable.message': 'This model’s service isn’t responding right now. Try another model or try again in a while.',
  'errors.system.permission':
    'A file or folder couldn’t be accessed because permission is missing. Make sure it is inside the chosen folder, or give the app access, and try again.',
  'errors.system.missing': 'A file or folder that was needed couldn’t be found. Check that it is still where it was and try again.',
  'errors.system.noSpace': 'There is no free space left on the disk. Free up some space and try again.',
  'errors.system.busy': 'Another program is using the file, or too many are open at once. Close them or wait a moment and try again.',
  'errors.system.exists': 'A file or folder with that name already exists. Pick another name or remove the extra one and try again.',
  'errors.system.unreadable': 'The reply arrived incomplete or in a format that couldn’t be read. Try again.',
  'errors.config.title': 'There is a problem with the settings',
  'errors.config.message': 'The settings for Lazunox or this folder could not be used. Check them on your computer and try again.',
  'errors.unknown.title': 'Something went wrong',
  'errors.unknown.message': 'An unexpected error happened. Try again; if it keeps happening, open “View details” and share it with support.'
} as const satisfies Messages<typeof es>
