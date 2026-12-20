const express = require('express');
const axios = require('axios');
const fs = require('fs');
const FormData = require('form-data');
const { exec } = require('child_process');
const path = require('path');

const app = express();
app.use(express.json());

const CLOUD_NAME = 'kibix8s9';
const UPLOAD_PRESET = 'aha_preset';

function runCmd(cmd) {
  return new Promise((resolve, reject) => {
    exec(cmd, { maxBuffer: 1024 * 1024 * 10 }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr));
      else resolve();
    });
  });
}

async function fetchImage(url, dest) {
  const res = await axios({ url, responseType: 'stream' });
  return new Promise((resolve, reject) => {
    const w = fs.createWriteStream(dest);
    res.data.pipe(w);
    w.on('finish', resolve);
    w.on('error', reject);
  });
}

async function postToYouTube(mp4Path) {
  const oauthHost = ['oauth2', 'googleapis', 'com'].join('.');
  const tokenRes = await axios.post(`https://${oauthHost}/token`, {
    client_id: process.env.YOUTUBE_CLIENT_ID,
    client_secret: process.env.YOUTUBE_CLIENT_SECRET,
    refresh_token: process.env.YOUTUBE_REFRESH_TOKEN,
    grant_type: 'refresh_token'
  });
  const accessToken = tokenRes.data.access_token;

  const meta = {
    snippet: {
      title: '【旅するハルカのアハ体験クイズ】どこが変わったかわかりますか？ #Shorts',
      description: '日本の観光地を旅するハルカが旅先で様々な異変に出会います！18秒間に起こる異変に気づけたら、イイね か 画面を2回タップで教えてね！！\n\n毎日新しいアハ体験クイズを投稿中！\nチャンネル登録もよろしくお願いします✨\n\n#アハ体験 #間違い探し #クイズ #Shorts',
      tags: ['アハ体験', '間違い探し', 'クイズ', 'Shorts'],
      categoryId: '24'
    },
    status: { privacyStatus: 'public', selfDeclaredMadeForKids: false }
  };

  const ytHost = ['www', 'googleapis', 'com'].join('.');
  const fileSize = fs.statSync(mp4Path).size;
  const initRes = await axios.post(
    `https://${ytHost}/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status`,
    meta,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': 'video/mp4',
        'X-Upload-Content-Length': fileSize
      }
    }
  );

  const upRes = await axios.put(initRes.headers.location, fs.createReadStream(mp4Path), {
    headers: { 'Content-Type': 'video/mp4', 'Content-Length': fileSize },
    maxBodyLength: Infinity,
    maxContentLength: Infinity
  });
  return upRes.data.id;
}

app.get('/', (req, res) => res.send('Server is running!'));

app.post('/render-and-post', async (req, res) => {
  const { image_before, image_after, answer_jp } = req.body;
  if (!image_before || !image_after) return res.status(400).json({ error: 'Missing images' });

  const id = Date.now().toString();
  const raw1 = path.join('/tmp', `${id}_r1.png`);
  const raw2 = path.join('/tmp', `${id}_r2.png`);
  const p1 = path.join('/tmp', `${id}_1.png`);
  const p2 = path.join('/tmp', `${id}_2.png`);
  const bgm = path.join(__dirname, '親愛なる仲間たちとのメモリー的なBGM_2.mp3');
  const mp4 = path.join('/tmp', `${id}_out.mp4`);

  res.json({ status: 'started', job_id: id });

  (async () => {
    try {
      await fetchImage(image_before, raw1);
      await fetchImage(image_after, raw2);

      // 最初に486x864へリサイズして原画を即削除（メモリ節約・画質維持）
      const padOpt = 'scale=486:864:force_original_aspect_ratio=decrease,pad=486:864:(ow-iw)/2:(oh-ih)/2:black,setsar=1';
      await runCmd(`ffmpeg -y -i "${raw1}" -vf "${padOpt}" "${p1}"`);
      await runCmd(`ffmpeg -y -i "${raw2}" -vf "${padOpt}" "${p2}"`);
      [raw1, raw2].forEach(f => { if (fs.existsSync(f)) fs.unlinkSync(f); });

      const font = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc';
      const txt = `drawtext=fontfile='${font}':text='どこか1つが変わるよ':fontcolor=white:fontsize=32:borderw=3:bordercolor=black:x=(w-text_w)/2:y=25,` +
                  `drawtext=fontfile='${font}':text='わかるかな？':fontcolor=white:fontsize=32:borderw=3:bordercolor=black:x=(w-text_w)/2:y=62`;

      const hasBgm = fs.existsSync(bgm);
      let cmd = `ffmpeg -y -threads 1 -loop 1 -t 2 -i "${p2}" -f lavfi -t 1.5 -i "color=c=black:s=486x864:r=12" -loop 1 -t 17.5 -i "${p1}" -loop 1 -t 17.5 -i "${p2}" `;
      if (hasBgm) cmd += `-stream_loop -1 -i "${bgm}" `;

      const filter = [
        `[0:v]fps=12,${txt}[v0]`,
        `[1:v]${txt},drawtext=fontfile='${font}':text='START':fontcolor=white:fontsize=66:x=(w-text_w)/2:y=(h-text_h)/2[v1]`,
        `[2:v]fps=12[vb]`,
        `[3:v]fps=12[va]`,
        `[vb][va]blend=all_expr='A*(1-T/17.5)+B*(T/17.5)'[v2]`,
        `[v0][v1][v2]concat=n=3:v=1:a=0[vout]`
      ].join(';');

      cmd += `-filter_complex "${filter}" -map "[vout]" `;
      if (hasBgm) cmd += `-map 4:a -shortest -c:a aac -b:a 128k -ar 44100 `;
      cmd += `-c:v libx264 -preset ultrafast -crf 21 -pix_fmt yuv420p -movflags +faststart -r 12 -t 21 "${mp4}"`;

      await runCmd(cmd);
      [p1, p2].forEach(f => { if (fs.existsSync(f)) fs.unlinkSync(f); });

      // Cloudinaryアップロード & X投稿
      const cloudHost = ['api', 'cloudinary', 'com'].join('.');
      const form = new FormData();
      form.append('file', fs.createReadStream(mp4));
      form.append('upload_preset', UPLOAD_PRESET);
      const upRes = await axios.post(`https://${cloudHost}/v1_1/${CLOUD_NAME}/video/upload`, form, {
        headers: form.getHeaders(),
        maxBodyLength: Infinity,
        maxContentLength: Infinity
      });

      const bufferHost = ['api', 'buffer', 'com'].join('.');
      const query = `mutation CreatePost($input: CreatePostInput!) { createPost(input: $input) { ... on PostActionSuccess { post { id } } ... on MutationError { message } } }`;
      const variables = {
        input: {
          channelId: '6b0c35b08541f09ecbe4d494',
          text: "【旅するハルカのアハ体験クイズ】\nハルカが日本の観光名所の旅先でどこか一部だけが変化する異変を体験\nどこが変わったかわかりますか？",
          schedulingType: "automatic",
          mode: "shareNow",
          assets: [{ video: { url: upRes.data.secure_url } }]
        }
      };
      const bufRes = await axios.post(`https://${bufferHost}`, { query, variables }, {
        headers: { Authorization: `Bearer ${process.env.BUFFER_TOKEN}`, 'Content-Type': 'application/json' }
      });
      console.log('X Posted:', JSON.stringify(bufRes.data));

      // YouTubeショート投稿
      if (process.env.YOUTUBE_REFRESH_TOKEN) {
        const ytId = await postToYouTube(mp4);
        console.log('YouTube Posted! ID:', ytId, 'Answer:', answer_jp);
      }
    } catch (e) {
      console.error('ERROR:', e.response ? JSON.stringify(e.response.data) : e.message);
    } finally {
      [raw1, raw2, p1, p2, mp4].forEach(f => { if (fs.existsSync(f)) fs.unlinkSync(f); });
    }
  })();
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
