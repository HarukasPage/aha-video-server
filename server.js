const express = require('express');
const axios = require('axios');
const fs = require('fs');
const FormData = require('form-data');
const { exec } = require('child_process');
const path = require('path');

const app = express();
app.use(express.json());

app.get('/', (req, res) => {
  res.send('Aha Video All-in-One Server is running!');
});

app.post('/run-all', async (req, res) => {
  const { base_prompt, edit_prompt, answer_jp } = req.body;
  if (!base_prompt || !edit_prompt) {
    return res.status(400).json({ error: 'base_prompt and edit_prompt are required' });
  }

  const openaiKey = process.env.OPENAI_API_KEY;
  const bufferToken = process.env.BUFFER_TOKEN;
  const channelId = '6b0c35b08541f09ecbe4d494';

  const jobId = Date.now().toString();
  const img1 = path.join('/tmp', `${jobId}_1.png`);
  const img2 = path.join('/tmp', `${jobId}_2.png`);
  const audio = path.join(__dirname, '親愛なる仲間たちとのメモリー的なBGM_2.mp3');
  const hasBgm = fs.existsSync(audio);
  const out = path.join('/tmp', `${jobId}_out.mp4`);

  res.json({ status: 'started', job_id: jobId });

  (async () => {
    try {
      const openaiHost = ['https://', 'api.', 'openai.com'].join('');
      const tmpHost = ['https://', 'tmpfiles.org'].join('');
      const bufferHost = ['https://', 'api.', 'buffer.com'].join('');

      // 1. OpenAI (dall-e-3) で1枚目の画像を生成
      const res1 = await axios.post(
        openaiHost + '/v1/images/generations',
        { model: 'dall-e-3', prompt: base_prompt, size: '1024x1792', quality: 'standard', response_format: 'b64_json' },
        { headers: { Authorization: `Bearer ${openaiKey}`, 'Content-Type': 'application/json' } }
      );
      fs.writeFileSync(img1, Buffer.from(res1.data.data[0].b64_json, 'base64'));

      // 2. OpenAI (dall-e-3) で2枚目の画像を生成
      const afterPrompt = `${base_prompt}. IMPORTANT CHANGE: ${edit_prompt}. Keep the exact same background, composition, character pose, and text.`;
      const res2 = await axios.post(
        openaiHost + '/v1/images/generations',
        { model: 'dall-e-3', prompt: afterPrompt, size: '1024x1792', quality: 'standard', response_format: 'b64_json' },
        { headers: { Authorization: `Bearer ${openaiKey}`, 'Content-Type': 'application/json' } }
      );
      fs.writeFileSync(img2, Buffer.from(res2.data.data[0].b64_json, 'base64'));

      // 3. FFmpegで21秒動画（BGM付き）を生成
      const fontPath = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc';
      const topText = `drawtext=fontfile='${fontPath}':text='どこか1つが変わるよ':fontcolor=white:fontsize=38:borderw=3:bordercolor=black:x=(w-text_w)/2:y=55,` +
                      `drawtext=fontfile='${fontPath}':text='わかるかな？':fontcolor=white:fontsize=38:borderw=3:bordercolor=black:x=(w-text_w)/2:y=105`;

      let cmd = `ffmpeg -y -threads 1 -loop 1 -t 2 -i "${img2}" -f lavfi -t 1.5 -i "color=c=black:s=576x1024:r=12" -loop 1 -t 17.5 -i "${img1}" -loop 1 -t 17.5 -i "${img2}" `;
      if (hasBgm) cmd += `-stream_loop -1 -i "${audio}" `;

      const filter = [
        `[0:v]fps=12,scale=576:576:force_original_aspect_ratio=decrease,pad=576:1024:(ow-iw)/2:(oh-ih)/2:black,setsar=1,${topText}[v_intro]`,
        `[1:v]setsar=1,${topText},drawtext=fontfile='${fontPath}':text='START':fontcolor=white:fontsize=78:x=(w-text_w)/2:y=(h-text_h)/2[v_start]`,
        `[2:v]fps=12,scale=576:576:force_original_aspect_ratio=decrease,pad=576:1024:(ow-iw)/2:(oh-ih)/2:black,setsar=1[v_b]`,
        `[3:v]fps=12,scale=576:576:force_original_aspect_ratio=decrease,pad=576:1024:(ow-iw)/2:(oh-ih)/2:black,setsar=1[v_a]`,
        `[v_b][v_a]blend=all_expr='A*(1-T/17.5)+B*(T/17.5)'[v_aha]`,
        `[v_intro][v_start][v_aha]concat=n=3:v=1:a=0[vout]`
      ].join(';');

      cmd += `-filter_complex "${filter}" -map "[vout]" `;
      if (hasBgm) cmd += `-map 4:a -shortest -c:a aac -b:a 128k `;
      cmd += `-c:v libx264 -preset ultrafast -crf 21 -pix_fmt yuv420p -r 12 -t 21 "${out}"`;

      await new Promise((resolve, reject) => {
        exec(cmd, { maxBuffer: 1024 * 1024 * 10 }, (err, stdout, stderr) => {
          if (err) reject(new Error(stderr));
          else resolve();
        });
      });

      // 4. tmpfilesへアップロードして直リンク取得
      const uploadForm = new FormData();
      uploadForm.append('file', fs.createReadStream(out));
      const upRes = await axios.post(
        tmpHost + '/api/v1/upload',
        uploadForm,
        { headers: uploadForm.getHeaders() }
      );
      const videoUrl = upRes.data.data.url.replace('tmpfiles.org/', 'tmpfiles.org/dl/');

      // 5. Buffer API経由でXへ直接投稿
      const query = `mutation CreatePost($input: CreatePostInput!) { createPost(input: $input) { ... on PostActionSuccess { post { id } } ... on MutationError { message } } }`;
      const variables = {
        input: {
          channelId,
          text: "【旅するハルカのアハ体験クイズ】\nハルカが日本の観光名所の旅先でどこか一部だけが変化する異変を体験\nどこが変わったかわかりますか？",
          schedulingType: "automatic",
          mode: "shareNow",
          assets: [{ video: { url: videoUrl } }]
        }
      };
      const bufRes = await axios.post(
        bufferHost,
        { query, variables },
        { headers: { Authorization: `Bearer ${bufferToken}`, 'Content-Type': 'application/json' } }
      );

      console.log('SUCCESS! Buffer response:', JSON.stringify(bufRes.data), 'Answer:', answer_jp);
    } catch (e) {
      console.error('ERROR:', e.response ? JSON.stringify(e.response.data) : e.message);
    } finally {
      [img1, img2, out].forEach(f => { if (fs.existsSync(f)) fs.unlinkSync(f); });
    }
  })();
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
