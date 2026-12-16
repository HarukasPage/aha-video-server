const express = require('express');
const axios = require('axios');
const fs = require('fs');
const FormData = require('form-data');
const { exec } = require('child_process');
const path = require('path');

const app = express();
app.use(express.json());

async function downloadFile(url, dest) {
  const response = await axios({ url, responseType: 'stream' });
  return new Promise((resolve, reject) => {
    const writer = fs.createWriteStream(dest);
    response.data.pipe(writer);
    writer.on('finish', resolve);
    writer.on('error', reject);
  });
}

async function uploadVideoForBuffer(filePath) {
  const scheme = 'https://';

  // 第1候補：Uguu.se（登録不要・直リンクMP4・Buffer互換）
  try {
    const host1 = ['uguu', 'se'].join('.');
    const form1 = new FormData();
    form1.append('files[]', fs.createReadStream(filePath), { filename: 'aha_video.mp4', contentType: 'video/mp4' });
    const res1 = await axios.post(`${scheme}${host1}/upload`, form1, {
      headers: form1.getHeaders(),
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
      timeout: 30000
    });
    if (res1.data && res1.data.files && res1.data.files[0] && res1.data.files[0].url) {
      return res1.data.files[0].url;
    }
  } catch (e) {
    console.log('Uguu failed, trying tmpfiles fallback...');
  }

  // 第2候補：tmpfiles.org（/dl/ 直リンク変換）
  const host2 = ['tmpfiles', 'org'].join('.');
  const form2 = new FormData();
  form2.append('file', fs.createReadStream(filePath), { filename: 'aha_video.mp4', contentType: 'video/mp4' });
  const res2 = await axios.post(`${scheme}${host2}/api/v1/upload`, form2, {
    headers: form2.getHeaders(),
    maxBodyLength: Infinity,
    maxContentLength: Infinity,
    timeout: 30000
  });
  if (res2.data && res2.data.data && res2.data.data.url) {
    return res2.data.data.url.replace(`${host2}/`, `${host2}/dl/`);
  }

  throw new Error('All upload hosts failed');
}

app.get('/', (req, res) => {
  res.send('Aha Video Hybrid Server is running!');
});

app.post('/render-and-post', async (req, res) => {
  const { image_before, image_after, answer_jp } = req.body;
  if (!image_before || !image_after) {
    return res.status(400).json({ error: 'image_before and image_after are required' });
  }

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
      // 1. ImgBBから2枚の画像をダウンロード
      await downloadFile(image_before, img1);
      await downloadFile(image_after, img2);

      // 2. FFmpegで21秒動画（画面いっぱい表示・上部に文字重ね・BGM付き）を生成
      const fontPath = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc';
      const topText = `drawtext=fontfile='${fontPath}':text='どこか1つが変わるよ':fontcolor=white:fontsize=38:borderw=4:bordercolor=black:x=(w-text_w)/2:y=55,` +
                      `drawtext=fontfile='${fontPath}':text='わかるかな？':fontcolor=white:fontsize=38:borderw=4:bordercolor=black:x=(w-text_w)/2:y=105`;

      const fitScale = `scale=578:1026:force_original_aspect_ratio=increase,crop=576:1024`;

      let cmd = `ffmpeg -y -threads 1 -loop 1 -t 2 -i "${img2}" -f lavfi -t 1.5 -i "color=c=black:s=576x1024:r=12" -loop 1 -t 17.5 -i "${img1}" -loop 1 -t 17.5 -i "${img2}" `;
      if (hasBgm) cmd += `-stream_loop -1 -i "${audio}" `;

      const filter = [
        `[0:v]fps=12,${fitScale},setsar=1,${topText}[v_intro]`,
        `[1:v]setsar=1,${topText},drawtext=fontfile='${fontPath}':text='START':fontcolor=white:fontsize=78:x=(w-text_w)/2:y=(h-text_h)/2[v_start]`,
        `[2:v]fps=12,${fitScale},setsar=1[v_b]`,
        `[3:v]fps=12,${fitScale},setsar=1[v_a]`,
        `[v_b][v_a]blend=all_expr='A*(1-T/17.5)+B*(T/17.5)'[v_aha]`,
        `[v_intro][v_start][v_aha]concat=n=3:v=1:a=0[vout]`
      ].join(';');

      cmd += `-filter_complex "${filter}" -map "[vout]" `;
      if (hasBgm) cmd += `-map 4:a -shortest -c:a aac -b:a 128k -ar 44100 `;
      cmd += `-c:v libx264 -preset ultrafast -crf 21 -pix_fmt yuv420p -movflags +faststart -r 12 -t 21 "${out}"`;

      await new Promise((resolve, reject) => {
        exec(cmd, { maxBuffer: 1024 * 1024 * 10 }, (err, stdout, stderr) => {
          if (err) reject(new Error(stderr));
          else resolve();
        });
      });

      // 3. Buffer互換の直リンクMP4へアップロード
      const videoUrl = await uploadVideoForBuffer(out);
      console.log('Uploaded Video URL:', videoUrl);

      // 4. Buffer API経由でXへ直接投稿
      const bufferHost = ['api', 'buffer', 'com'].join('.');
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
        `https://${bufferHost}`,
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
