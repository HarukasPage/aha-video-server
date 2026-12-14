const express = require('express');
const axios = require('axios');
const fs = require('fs');
const { exec } = require('child_process');
const path = require('path');

const app = express();
app.use(express.json());

const jobs = {};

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

// 1. 動画生成の受付（1秒以内に即座にjobIdを返すので絶対にタイムアウトしない）
app.post('/render', async (req, res) => {
  const { image_before, image_after } = req.body;
  if (!image_before || !image_after) {
    return res.status(400).json({ error: 'image_before and image_after are required' });
  }

  const jobId = Date.now().toString();
  jobs[jobId] = { status: 'processing' };
  res.json({ job_id: jobId });

  // 裏側で動画生成とアップロードを実行
  (async () => {
    const img1 = path.join('/tmp', `${jobId}_1.png`);
    const img2 = path.join('/tmp', `${jobId}_2.png`);
    const audio = path.join(__dirname, '親愛なる仲間たちとのメモリー的なBGM_2.mp3');
    const hasBgm = fs.existsSync(audio);
    const out = path.join('/tmp', `${jobId}_out.mp4`);

    try {
      await downloadFile(image_before, img1);
      await downloadFile(image_after, img2);

      const fontPath = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc';
      const topText = "drawtext=fontfile='" + fontPath + "':text='どこか1つが変わるよ':fontcolor=white:fontsize=44:borderw=4:bordercolor=black:x=(w-text_w)/2:y=70," +
                      "drawtext=fontfile='" + fontPath + "':text='わかるかな？':fontcolor=white:fontsize=44:borderw=4:bordercolor=black:x=(w-text_w)/2:y=130";

      let cmd = `ffmpeg -y -threads 1 -loop 1 -t 2 -i "${img2}" -f lavfi -t 1.5 -i "color=c=black:s=720x1280:r=15" -loop 1 -t 17.5 -i "${img1}" -loop 1 -t 17.5 -i "${img2}" `;
      if (hasBgm) {
        cmd += `-stream_loop -1 -i "${audio}" `;
      }

      const filter = [
        `[0:v]fps=15,scale=720:720:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2:black,setsar=1,${topText}[v_intro]`,
        `[1:v]setsar=1,${topText},drawtext=fontfile='${fontPath}':text='START':fontcolor=white:fontsize=90:x=(w-text_w)/2:y=(h-text_h)/2[v_start]`,
        `[2:v]fps=15,scale=720:720:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2:black,setsar=1,format=yuv420p[v_b]`,
        `[3:v]fps=15,scale=720:720:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2:black,setsar=1,format=yuva420p,fade=t=in:st=0:d=17.5:alpha=1[v_a]`,
        `[v_b][v_a]overlay=0:0:format=auto[v_aha]`,
        `[v_intro][v_start][v_aha]concat=n=3:v=1:a=0[vout]`
      ].join(';');

      cmd += `-filter_complex "${filter}" -map "[vout]" `;
      if (hasBgm) {
        cmd += `-map 4:a -shortest -c:a aac -b:a 128k `;
      }
      cmd += `-c:v libx264 -preset ultrafast -crf 24 -pix_fmt yuv420p -r 15 -t 21 "${out}"`;

      exec(cmd, { maxBuffer: 1024 * 1024 * 10 }, (error, stdout, stderr) => {
        if (error) {
          jobs[jobId] = { status: 'error', details: stderr };
          return;
        }
        exec(`curl -s -F "file=@${out}" https://tmpfiles.org`, (curlErr, curlOut) => {
          [img1, img2, out].forEach(f => { if (fs.existsSync(f)) fs.unlinkSync(f); });
          if (curlErr) {
            jobs[jobId] = { status: 'error', details: curlErr.message };
            return;
          }
          try {
            const parsed = JSON.parse(curlOut);
            const directUrl = parsed.data.url.replace('tmpfiles.org/', 'tmpfiles.org/dl/');
            jobs[jobId] = { status: 'done', video_url: directUrl };
          } catch (e) {
            jobs[jobId] = { status: 'error', details: curlOut };
          }
        });
      });
    } catch (err) {
      jobs[jobId] = { status: 'error', details: err.message };
    }
  })();
});

// 2. 出来上がった動画URLの受け取り（1秒以内に即座にURLを返す）
app.get('/status/:jobId', (req, res) => {
  const job = jobs[req.params.jobId];
  if (!job) return res.status(404).json({ error: 'Job not found' });
  res.json(job);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
