-- Fixed challenge catalogue: 14 prompts, in order, from plan section 5.
-- Idempotent. Missing rows are inserted. Published rows are never rewritten. If an existing row differs
-- from this reviewed content, the seed stops so the difference can be reviewed and migrated deliberately.
-- The Kannada prompts await fluent review. The application keeps Kannada disabled until review.
-- One statement only: the CLI pipelines seed statements, so objects created earlier in this file
-- would not exist when later statements are analysed.

do $$
declare
  v_catalogue constant text[] := array[
    ['Describe your favourite childhood game', 'ನಿಮ್ಮ ನೆಚ್ಚಿನ ಬಾಲ್ಯದ ಆಟವನ್ನು ವಿವರಿಸಿ'],
    ['Describe your favourite meal', 'ನಿಮ್ಮ ನೆಚ್ಚಿನ ಊಟವನ್ನು ವಿವರಿಸಿ'],
    ['Describe your ideal Sunday', 'ನಿಮ್ಮ ಆದರ್ಶ ಭಾನುವಾರವನ್ನು ವಿವರಿಸಿ'],
    ['Describe what you enjoy about a rainy day', 'ಮಳೆಯ ದಿನದಲ್ಲಿ ನಿಮಗೆ ಇಷ್ಟವಾಗುವುದನ್ನು ವಿವರಿಸಿ'],
    ['Describe a place you would like to visit', 'ನೀವು ಭೇಟಿ ನೀಡಲು ಬಯಸುವ ಸ್ಥಳವನ್ನು ವಿವರಿಸಿ'],
    ['Describe an invention you find useful', 'ನಿಮಗೆ ಉಪಯುಕ್ತವೆನಿಸುವ ಒಂದು ಆವಿಷ್ಕಾರವನ್ನು ವಿವರಿಸಿ'],
    ['Describe your favourite season', 'ನಿಮ್ಮ ನೆಚ್ಚಿನ ಋತುವನ್ನು ವಿವರಿಸಿ'],
    ['Describe a new skill you would like to learn', 'ನೀವು ಕಲಿಯಲು ಬಯಸುವ ಹೊಸ ಕೌಶಲ್ಯವನ್ನು ವಿವರಿಸಿ'],
    ['Describe a small thing that makes you happy', 'ನಿಮಗೆ ಸಂತೋಷ ನೀಡುವ ಒಂದು ಸಣ್ಣ ವಿಷಯವನ್ನು ವಿವರಿಸಿ'],
    ['Describe an imaginary superpower you would like to have', 'ನೀವು ಹೊಂದಲು ಬಯಸುವ ಒಂದು ಕಾಲ್ಪನಿಕ ಮಹಾಶಕ್ತಿಯನ್ನು ವಿವರಿಸಿ'],
    ['Describe your favourite sound', 'ನಿಮ್ಮ ನೆಚ್ಚಿನ ಶಬ್ದವನ್ನು ವಿವರಿಸಿ'],
    ['Describe your dream garden', 'ನಿಮ್ಮ ಕನಸಿನ ತೋಟವನ್ನು ವಿವರಿಸಿ'],
    ['Describe a hobby you enjoy', 'ನೀವು ಆನಂದಿಸುವ ಒಂದು ಹವ್ಯಾಸವನ್ನು ವಿವರಿಸಿ'],
    ['Describe your perfect holiday', 'ನಿಮ್ಮ ಪರಿಪೂರ್ಣ ರಜಾದಿನವನ್ನು ವಿವರಿಸಿ']
  ];
  i integer;
begin
  for i in 1..14 loop
    insert into vr_private.challenges (id, prompt_en, prompt_kn)
    values (i, v_catalogue[i][1], v_catalogue[i][2])
    on conflict (id) do nothing;
  end loop;

  if (select count(*) from vr_private.challenges) <> 14
     or exists (select 1 from vr_private.challenges c
                where c.prompt_en is distinct from v_catalogue[c.id][1]
                   or c.prompt_kn is distinct from v_catalogue[c.id][2]) then
    raise exception 'challenge catalogue differs from the reviewed seed; review before changing published prompts';
  end if;
end
$$;
