module.exports = (req, res) => {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.statusCode = 200;
  res.end(JSON.stringify({
    supabaseUrl: process.env.SUPABASE_URL || "https://pbdvcwlsnmlsrytuzyts.supabase.co",
    supabaseKey: process.env.SUPABASE_ANON_KEY || "sb_publishable_oHBeolsmPDbe187jz-qAlw_NXo2iUVp"
  }));
};
