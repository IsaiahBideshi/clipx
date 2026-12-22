import { supabase, getAuthenticatedUser, getBearerToken } from '../auth.js'
import { getFriendIds } from '../friendships.js'
import { canViewClip } from './stream.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default async function handler(req, res) {
  const allowedOrigin = process.env.CORS_ORIGIN || '*'
  res.setHeader('Access-Control-Allow-Origin', allowedOrigin)
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')

  if (req.method === 'OPTIONS') {
    return res.status(204).end()
  }
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ data: null, error: 'Method not allowed' })
  }

  let user = null
  if (req.method === 'GET' || getBearerToken(req)) {
    const { user: authenticatedUser, error: authError } = await getAuthenticatedUser(req)
    if (authError) {
      return res.status(401).json({ data: null, error: authError })
    }
    user = authenticatedUser
  }

  const { clipId, anonId } = (req.method === 'GET' ? req.query : req.body) || {}
  if (!UUID.test(clipId)) {
    return res.status(400).json({ data: null, error: 'Missing or invalid "clipId"' })
  }
  if (!user && !UUID.test(anonId)) {
    return res.status(400).json({ data: null, error: 'Missing or invalid "anonId"' })
  }

  try {
    const clip = await findClip(clipId)
    const visible = clip && (user ? await canViewClip(clip, user) : clip.visibility === 'public')
    if (!visible) {
      return res.status(404).json({ data: null, error: 'Clip not found' })
    }

    if (req.method === 'GET') {
      if (clip.owner_id !== user.id) {
        return res.status(403).json({ data: null, error: 'Only the owner can see who watched this clip' })
      }
      return res.status(200).json({ data: await listFriendViewers(clipId, user.id), error: null })
    }

    if (clip.owner_id === user?.id) {
      return res.status(200).json({ data: { counted: false }, error: null })
    }

    const { data: counted, error } = await supabase.rpc('record_clip_view', {
      viewed_clip_id: clipId,
      viewer: user?.id ?? null,
      anon: user ? null : anonId,
    })
    if (error) {
      throw new Error(`Failed to record clip view: ${error.message}`)
    }
    return res.status(200).json({ data: { counted }, error: null })
  } catch (err) {
    console.error('Error handling clip views:', err)
    return res.status(500).json({ data: null, error: 'Failed to handle clip views' })
  }
}

async function findClip(id) {
  const { data, error } = await supabase
    .from('clips')
    .select('owner_id, visibility')
    .eq('id', id)
    .maybeSingle()

  if (error) {
    throw new Error(`Failed to find clip: ${error.message}`)
  }
  return data
}

async function listFriendViewers(clipId, ownerId) {
  const { data, error } = await supabase
    .from('clip_views')
    .select('views, last_viewed_at, user:users(id, username, avatar_url)')
    .eq('clip_id', clipId)
    .in('viewer_id', await getFriendIds(ownerId))
    .order('last_viewed_at', { ascending: false })

  if (error) {
    throw new Error(`Failed to list clip viewers: ${error.message}`)
  }
  return data
}
