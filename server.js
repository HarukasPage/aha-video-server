const express = require('express');
const axios = require('axios');
const fs = require('fs');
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

app.get('/', (req, res) => {
  res.send('Aha Video Server is running!');
});

app.post('/render', async (req, res) => {
  const { image_before, image_after, bgm_url } = req.body;
  if (!image_before || !image_after) {
    return res.status(400).json({ error: 'image_before and image_after are required' });
  }

  const jobId = Date.now().toString();
  const img1 = path.join('/tmp', `${jobId}_1.png`);
  const img2 = path.join('/tmp', `${jobId}_2.png`);
  const audio = path.join('/tmp', `${jobId}_bgm.mp3`);
  const out = path.join('/tmp', `${jobId}_out.mp4`);

  try {
    await downloadFile(image_before, img1);
    await downloadFile(image_after, img2);
    if (bgm_url) {
      await downloadFile(bgm_url, audio);
    }

    const fontPath = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc';
    const topText = "drawtext=fontfile='" + fontPath + "':text='どこか1つが変わるよ':fontcolor=white:fontsize=64:borderw=6:bordercolor=black:x=(w-text_w)/2:y=110," +
                    "drawtext=fontfile='" + fontPath + "':text='わかるかな？':fontcolor=white:fontsize=64:borderw=6:bordercolor=black:x=(w-text_w)/2:y=195";

    let cmd = `ffmpeg -y -loop 1 -t 2 -i "${img2}" -f lavfi -t 1.5 -i "color=c=black:s=1080x1920:r=30" -loop 1 -t 17.5 -i "${img1}" -loop 1 -t 17.5 -i "${img2}" `;
    if (bgm_url) {
      cmd += `-i "${audio}" `;
    }

    const filter = [
      // 0〜2秒: 正解画像 + 上部テキスト
      `[0:v]scale=1080:1080:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black,setsar=1,${topText}[v_intro]`,
      // 2〜3.5秒: 暗転 + START + 上部テキスト
      `[1:v]setsar=1,${topText},drawtext=fontfile='${fontPath}':text='START':fontcolor=white:fontsize=130:x=(w-text_w)/2:y=(h-text_h)/2[v_start]`,
      // 3.5〜21秒: 17.5秒かけてゆっくりアハ体験変化
      `[2:v]scale=1080:1080:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black,setsar=1[v_b]`,
      `[3:v]scale=1080:1080:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black,setsar=1[v_a]`,
      `[v_b][v_a]xfade=transition=fade:duration=17.5:offset=0[v_aha]`,
      // 全体を結合（合計21秒）
      `[v_intro][v_start][v_aha]concat=n=3:v=1:a=0[vout]`
    ].join(';');

    cmd += `-filter_complex "${filter}" -map "[vout]" `;
    if (bgm_url) {
      cmd += `-map 4:a -shortest -c:a aac -b:a 128k `;
    }
    cmd += `-c:v libx264 -pix_fmt yuv420p -r 30 -t 21 "${out}"`;

    exec(cmd, (error, stdout, stderr) => {
      if (error) {
        console.error(stderr);
        return res.status(500).json({ error: 'FFmpeg failed', details: stderr });
      }
      res.sendFile(out, () => {
        [img1, img2, audio, out].forEach(f => { if (fs.existsSync(f)) fs.unlinkSync(f); });
      });
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
