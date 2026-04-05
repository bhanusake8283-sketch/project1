// ═══════════════════════════════════════════════
//  NotePai — Backend Server
//  Run: npm run dev
//  Runs on: http://localhost:3001
// ═══════════════════════════════════════════════

require('dotenv').config();
const express    = require('express');
const cors       = require('cors');
const bcrypt     = require('bcryptjs');
const jwt        = require('jsonwebtoken');
const { createClient } = require('@supabase/supabase-js');

const app  = express();
const PORT = process.env.PORT || 3001;

// ── Supabase client (service role — full access) ──
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
);

// ── Middleware ────────────────────────────────────
app.use(cors({ origin: '*' }));
app.use(express.json());

// ── JWT helper ────────────────────────────────────
const signToken  = (userId) => jwt.sign({ userId }, process.env.JWT_SECRET, { expiresIn: '7d' });
const verifyToken = (token)  => jwt.verify(token, process.env.JWT_SECRET);

// ── Auth middleware ───────────────────────────────
function requireAuth(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'No token provided' });
  }
  try {
    req.user = verifyToken(header.split(' ')[1]);
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}


// ════════════════════════════════════════════════
//  AUTH ROUTES
// ════════════════════════════════════════════════

// POST /api/auth/signup
app.post('/api/auth/signup', async (req, res) => {
  try {
    const { name, email, password } = req.body;

    if (!name || !email || !password)
      return res.status(400).json({ error: 'Name, email and password are required' });

    if (password.length < 6)
      return res.status(400).json({ error: 'Password must be at least 6 characters' });

    const { data: existing } = await supabase
      .from('users')
      .select('id')
      .eq('email', email.toLowerCase())
      .single();

    if (existing)
      return res.status(400).json({ error: 'An account with this email already exists' });

    const passwordHash = await bcrypt.hash(password, 12);

    const { data: user, error } = await supabase
      .from('users')
      .insert({ name, email: email.toLowerCase(), password_hash: passwordHash, plan: 'free' })
      .select('id, name, email, plan')
      .single();

    if (error) throw error;

    await supabase.from('usage').insert({
      user_id: user.id,
      ai_actions_today: 0,
      last_reset: new Date().toISOString().split('T')[0]
    });

    const token = signToken(user.id);
    res.status(201).json({ token, user });

  } catch (err) {
    console.error('Signup error:', err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});


// POST /api/auth/login
app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password)
      return res.status(400).json({ error: 'Email and password are required' });

    const { data: user } = await supabase
      .from('users')
      .select('id, name, email, plan, password_hash')
      .eq('email', email.toLowerCase())
      .single();

    if (!user)
      return res.status(401).json({ error: 'No account found with this email' });

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid)
      return res.status(401).json({ error: 'Incorrect password' });

    const token = signToken(user.id);
    const { password_hash, ...safeUser } = user;

    res.json({ token, user: safeUser });

  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});


// GET /api/auth/me
app.get('/api/auth/me', requireAuth, async (req, res) => {
  try {
    const { data: user } = await supabase
      .from('users')
      .select('id, name, email, plan, created_at')
      .eq('id', req.user.userId)
      .single();

    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({ user });

  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch user' });
  }
});


// ════════════════════════════════════════════════
//  NOTES ROUTES
// ════════════════════════════════════════════════

app.get('/api/notes', requireAuth, async (req, res) => {
  try {
    const { data: notes, error } = await supabase
      .from('notes')
      .select('id, title, body, folder, tags, created_at, updated_at')
      .eq('user_id', req.user.userId)
      .order('updated_at', { ascending: false });

    if (error) throw error;
    res.json({ notes });

  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch notes' });
  }
});


app.post('/api/notes', requireAuth, async (req, res) => {
  try {
    const { data: userData } = await supabase
      .from('users')
      .select('plan')
      .eq('id', req.user.userId)
      .single();

    if (userData.plan === 'free') {
      const { count } = await supabase
        .from('notes')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', req.user.userId);

      if (count >= 15)
        return res.status(403).json({
          error: 'Free plan limit reached',
          upgrade: true,
          message: 'Free plan allows 15 notes. Upgrade to Pro for unlimited notes.'
        });
    }

    const { title = '', body = '', folder = 'general', tags = [] } = req.body;

    const { data: note, error } = await supabase
      .from('notes')
      .insert({ user_id: req.user.userId, title, body, folder, tags })
      .select()
      .single();

    if (error) throw error;
    res.status(201).json({ note });

  } catch (err) {
    if (err.upgrade) return res.status(403).json(err);
    res.status(500).json({ error: 'Failed to create note' });
  }
});


app.put('/api/notes/:id', requireAuth, async (req, res) => {
  try {
    const { title, body, folder, tags } = req.body;

    const { data: note, error } = await supabase
      .from('notes')
      .update({ title, body, folder, tags, updated_at: new Date().toISOString() })
      .eq('id', req.params.id)
      .eq('user_id', req.user.userId)
      .select()
      .single();

    if (error) throw error;
    if (!note) return res.status(404).json({ error: 'Note not found' });

    res.json({ note });

  } catch (err) {
    res.status(500).json({ error: 'Failed to update note' });
  }
});


app.delete('/api/notes/:id', requireAuth, async (req, res) => {
  try {
    const { error } = await supabase
      .from('notes')
      .delete()
      .eq('id', req.params.id)
      .eq('user_id', req.user.userId);

    if (error) throw error;
    res.json({ success: true });

  } catch (err) {
    res.status(500).json({ error: 'Failed to delete note' });
  }
});


// ════════════════════════════════════════════════
//  AI ROUTES (existing — Gemini for note actions)
// ════════════════════════════════════════════════

app.post('/api/ai', requireAuth, async (req, res) => {
  try {
    const { action, text } = req.body;

    if (!text || !text.trim())
      return res.status(400).json({ error: 'No text provided' });

    const today = new Date().toISOString().split('T')[0];

    let { data: usage } = await supabase
      .from('usage')
      .select('*')
      .eq('user_id', req.user.userId)
      .single();

    if (!usage || usage.last_reset !== today) {
      await supabase.from('usage').upsert({
        user_id: req.user.userId,
        ai_actions_today: 0,
        last_reset: today
      });
      usage = { ai_actions_today: 0, last_reset: today };
    }

    const { data: userData } = await supabase
      .from('users').select('plan').eq('id', req.user.userId).single();

    const limit = userData.plan === 'pro' ? 999999 : 5;

    if (usage.ai_actions_today >= limit) {
      return res.status(403).json({
        error: 'Daily AI limit reached',
        upgrade: true,
        actionsUsed: usage.ai_actions_today,
        limit,
        message: `You have used all ${limit} free AI actions today. Upgrade to Pro for unlimited AI.`
      });
    }

    const prompts = {
      summarize: `Summarize the following note in 3 clear sentences. Be concise:\n\n${text}`,
      improve:   `Improve the writing of this note. Make it clearer, more professional, and engaging. Return only the improved text with no explanation:\n\n${text}`,
      bullets:   `Convert this note into a clean, well-organized bullet point list. Return only the bullet points:\n\n${text}`,
      ideas:     `Based on this note, suggest 5 specific, actionable ideas or next steps the writer could explore. Number them 1-5:\n\n${text}`,
      translate: `Translate this note to Hindi. Return only the Hindi translation:\n\n${text}`,
    };

    const prompt = prompts[action];
    if (!prompt)
      return res.status(400).json({ error: `Unknown action: ${action}` });

    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { maxOutputTokens: 1000, temperature: 0.7 }
        })
      }
    );

    const geminiData = await geminiRes.json();
    const result = geminiData.candidates?.[0]?.content?.parts?.[0]?.text;

    if (!result)
      return res.status(500).json({ error: 'AI returned no response. Please try again.' });

    await supabase.from('usage')
      .update({ ai_actions_today: (usage.ai_actions_today || 0) + 1 })
      .eq('user_id', req.user.userId);

    res.json({
      result,
      actionsUsed: (usage.ai_actions_today || 0) + 1,
      limit
    });

  } catch (err) {
    console.error('AI error:', err);
    res.status(500).json({ error: 'AI request failed. Please try again.' });
  }
});


// ════════════════════════════════════════════════
//  CHATBOT ROUTE  ← NEW: powers the widget
// ════════════════════════════════════════════════

// POST /api/chat
// Body: { messages: [{role, content}], clientId?: string }
// No auth required — this is the public-facing widget endpoint

app.post('/api/chat', async (req, res) => {
  try {
    const { messages, clientId } = req.body;

    if (!messages || !Array.isArray(messages) || messages.length === 0)
      return res.status(400).json({ error: 'No messages provided' });

    // ── Per-clientId system prompt lookup ─────────
    // If you have a clients table in Supabase, fetch their custom prompt here.
    // For now we fall back to the default NotePai support prompt.
    let systemPrompt = `You are NotePai's friendly AI assistant. Help users with questions about NotePai — an AI-powered note-taking app. Topics include: features (AI summarize, improve, bullets, ideas, translate), pricing (Free: 15 notes + 5 AI actions/day; Pro: $9/month for unlimited), how to sign up, how to use the app, and general support. Be concise, warm, and helpful. Keep answers to 2-3 sentences unless more detail is needed.`;

    // Optional: load a custom prompt per clientId from Supabase
    if (clientId) {
      const { data: client } = await supabase
        .from('chatbot_clients')
        .select('system_prompt, bot_name')
        .eq('client_id', clientId)
        .single();

      if (client?.system_prompt) {
        systemPrompt = client.system_prompt;
      }
    }

    // ── Call Anthropic Claude API ──────────────────
    const anthropicRes = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-20250514',
        max_tokens: 800,
        system: systemPrompt,
        messages: messages.slice(-10) // keep last 10 messages to manage tokens
      })
    });

    const anthropicData = await anthropicRes.json();

    if (!anthropicRes.ok) {
      console.error('Anthropic error:', anthropicData);
      return res.status(500).json({ error: 'AI service unavailable. Please try again.' });
    }

    const reply = anthropicData?.content?.[0]?.text;
    if (!reply) return res.status(500).json({ error: 'No response from AI.' });

    res.json({ reply });

  } catch (err) {
    console.error('Chat error:', err);
    res.status(500).json({ error: 'Chat failed. Please try again.' });
  }
});


// ════════════════════════════════════════════════
//  USAGE ROUTE
// ════════════════════════════════════════════════

app.get('/api/usage', requireAuth, async (req, res) => {
  try {
    const today = new Date().toISOString().split('T')[0];
    const { data: usage } = await supabase
      .from('usage').select('*').eq('user_id', req.user.userId).single();

    const { data: userData } = await supabase
      .from('users').select('plan').eq('id', req.user.userId).single();

    const limit = userData?.plan === 'pro' ? 999999 : 5;
    const actionsUsed = (usage?.last_reset === today) ? (usage?.ai_actions_today || 0) : 0;

    res.json({
      plan: userData?.plan || 'free',
      actionsUsed,
      limit,
      actionsLeft: Math.max(0, limit - actionsUsed)
    });

  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch usage' });
  }
});


// ════════════════════════════════════════════════
//  HEALTH CHECK
// ════════════════════════════════════════════════
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', message: 'NotePai backend is running' });
});


// ── Start server ──────────────────────────────
app.listen(PORT, () => {
  console.log(`\n✅ NotePai backend running at http://localhost:${PORT}`);
  console.log(`   Health check: http://localhost:${PORT}/api/health`);
  console.log(`   Chat API:     http://localhost:${PORT}/api/chat\n`);
});
