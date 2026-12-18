import axios from 'axios';                                                
  import fs from 'fs';                    
                                                                            
  const config = JSON.parse(fs.readFileSync('./print-worker-config.json',   
  'utf-8'));                              
                                                                            
  console.log('Testing API connection...');                                 
  console.log('API URL:', config.api_url);
  console.log('Restaurant ID:', config.restaurant_id);                      
  console.log('Token:', config.printer_token.substring(0, 20) + '...');
                                              
  const api = axios.create({                                                
    baseURL: config.api_url,
    timeout: 5000,                                                          
    headers: {                                                  
      'Authorization': `Bearer ${config.printer_token}`                     
    }                                                                     
  });                                     
                                                                          
  api.get(`/print-queue/${config.restaurant_id}/pending`)                   
    .then(res => {
      console.log('✅ Connected!');                                         
      console.log('Pending jobs:', res.data.data.jobs.length);  
      console.log(JSON.stringify(res.data, null, 2));
    })                                                                    
    .catch(err => {                                                         
      console.error('❌ Failed:', err.message);
      if (err.response) {                                                   
        console.error('Status:', err.response.status);          
        console.error('Data:', err.response.data);                          
      }                                                                     
    }); 